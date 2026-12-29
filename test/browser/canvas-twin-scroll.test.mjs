/**
 * The Static Twin engine in real browsers (canvas-twin.test.mjs), where a
 * design is scrolled: it keeps its place, and its lists', at rest and live
 * again, and what is fixed or laid out on its screen is drawn at rest where it
 * is live. A file of its own, so the two run beside each other.
 *
 * Run with `pnpm test:browser`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { withListWheel } from "../helpers/list-wheel.mjs";
import {
  cardOf,
  copyOf,
  drawTwins,
  ENGINES,
  frames,
  gone,
  liveFrame,
  seen,
  settledTwin,
  stage,
  twoAtATime,
  until,
} from "../helpers/twin-stage.mjs";

drawTwins();

const LONG = `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}#area{height:90px;overflow:auto}</style></head><body><div id="area">${"<p>Inner</p>".repeat(20)}</div>${Array.from({ length: 60 }, (_, i) => `<p>Line ${i + 1}</p>`).join("")}</body></html>`;

const HELD = `<img alt="" src="https://held.test/a.svg" style="position:absolute">`;
const AREA = (rows, script) =>
  `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}#area{height:150px;overflow:auto}</style></head><body><div id="area">${rows}</div><p>Below</p><script>const area=document.getElementById("area");${script}</script></body></html>`;
const ROWS = "<p>Row</p>".repeat(40);

/** How far the page in `frame`, or its body, is scrolled down. */
const pageTop = () => Math.max(scrollY, document.body.scrollTop);
const scrolledTo = (frame, y) =>
  until(frame, `the page at ${y}`, (at) => window.scrollY === at, y);
const scrolledPast = (frame, y) =>
  until(frame, `the page past ${y}`, (least) => window.scrollY >= least, y);
/** The list `#area` in `frame`, at `top` or at least there. */
const listAt = (frame, top) =>
  until(
    frame,
    `its list at ${top}`,
    (at) => document.getElementById("area").scrollTop === at,
    top,
  );
const listPast = (frame, top) =>
  until(
    frame,
    `its list past ${top}`,
    (least) => document.getElementById("area").scrollTop >= least,
    top,
  );
const listTop = (frame) =>
  frame.evaluate(() => document.getElementById("area").scrollTop);
const lines = (frame, count) =>
  until(
    frame,
    `${count} lines`,
    (least) => document.querySelectorAll("p").length >= least,
    count,
  );

/** A canvas whose designs, 300 × 300, are used with a mouse, one live at a
 *  time. */
class Scrolled {
  constructor(canvas, page) {
    this.canvas = canvas;
    this.page = page;
  }

  /** A design with `HELD` in it loads for as long as this picture is held. */
  hold() {
    this.held = new Promise((resolve) => (this.answer = resolve));
  }

  async open(designs, { pinned, held = false } = {}) {
    this.answer = () => {};
    if (held) this.hold();
    await this.page.route("https://held.test/**", async (route) => {
      await this.held;
      await route.fulfill({ contentType: "image/svg+xml", body: "<svg/>" });
    });
    await this.canvas.mount({
      pool: 1,
      pages: Object.entries(designs).map(([key, html]) => ({
        key,
        title: key,
        html,
        viewport: { width: 300, height: 300 },
        pinnedLive: key === pinned,
      })),
    });
  }

  /** Rests the pointer on a design, over its lines or its list, until it is
   *  live and drawn over its still copy: a wheel before that can be lost. */
  async reach(key, y = 200) {
    const box = await this.canvas.box(key);
    await this.page.mouse.move(box.x + 40, box.y + y);
    await this.page.mouse.move(box.x + 44, box.y + y);
    const frame = await until(
      this.page,
      `${key} to be live`,
      ([live, copy]) => {
        const element = document.querySelector(live);
        return document.querySelector(copy)?.style.visibility === "hidden" &&
          element?.getBoundingClientRect().width > 0
          ? element
          : null;
      },
      [liveFrame(key), copyOf(key)],
    );
    return frame.asElement().contentFrame();
  }

  leave() {
    return this.page.mouse.move(1279, 799);
  }

  async wheel(x, y) {
    await this.page.mouse.wheel(x, y);
  }

  async click(key, x = 60, y = 250) {
    const box = await this.canvas.box(key);
    await this.page.mouse.click(box.x + x, box.y + y);
  }

  /** Waits until a design is at rest, and gives where its still copy is
   *  scrolled to: the page (`y`, `x`), where its first line is drawn, and its
   *  list. */
  async rest(key) {
    const at = await until(
      this.page,
      `${key} to be at rest`,
      ([card, copy]) => {
        const twin = document.querySelector(copy);
        if (document.querySelector(`${card} iframe`)) return null;
        // Its frame gone, its card is never left with nothing drawn.
        if (!twin) return { blank: true };
        if (twin.style.visibility === "hidden") return null;
        const root = twin.shadowRoot;
        const { top, left } = root.querySelector("[data-cp-twin-box]").style;
        const body = root.querySelector("cp-page-body");
        return {
          // The page's own place, and its body's when that is what scrolls.
          y: Math.abs(parseFloat(top || "0")) + body.scrollTop,
          drawn:
            twin.getBoundingClientRect().top -
            body.querySelector("p, div")?.getBoundingClientRect().top,
          x: -parseFloat(left || "0"),
          list: root.querySelector("#area")?.scrollTop ?? 0,
        };
      },
      [cardOf(key), copyOf(key)],
    );
    const rest = await at.jsonValue();
    assert.ok(!rest.blank, `${key} has neither its frame nor its still copy`);
    return rest;
  }

  /** Waits until a frame says its settled DOM, since `from`. */
  settled(from = 0) {
    return this.canvas.untilSaid(
      "that it has settled",
      (each) => each.type === "dom-snapshot" && each.settled === true,
      null,
      from,
    );
  }

  count(type) {
    return this.canvas
      .said((each, wanted) => each.type === wanted, type)
      .then(({ length }) => length);
  }

  /** No design was held as changed: scrolling one is no change to it. */
  async unchanged() {
    assert.deepEqual(
      await this.canvas.said(
        (each) => each.changed === true && (each.key ?? "one that went"),
      ),
      [],
      "held as changed",
    );
  }
}

const scrolled = (engine, designs, run, { launch, ...options } = {}) =>
  stage(engine, { width: 1280, height: 800, launch }, async (canvas, page) => {
    const on = new Scrolled(canvas, page);
    await on.open(designs, options);
    await run(on, page, canvas);
  });

/** Runs one case of several; what fails in it says which it was. */
const named = async (what, run) => {
  try {
    await run();
  } catch (error) {
    // (A new one: what is printed of an error is fixed when it is made.)
    throw new Error(`a design ${what}: ${error.message}`, { cause: error });
  }
};

for (const [name, engine] of ENGINES) {
  test(`${name}: a design only scrolled keeps its place at rest and once live again, however soon the pointer leaves it, and is not held as changed (#33435)`, () =>
    scrolled(engine, { a: LONG, b: LONG }, async (on, page, canvas) => {
      // Its page has settled, so nothing but the scroll is left to say.
      let frame = await on.reach("a");
      await on.settled();
      const copies = await on.count("dom-snapshot");
      // Left while it still scrolls. Each drawn frame is watched: no still
      // copy at the top is ever seen.
      await page.evaluate(
        ([card, copy]) => {
          window.__tops = [];
          const look = () => {
            const twin = document.querySelector(copy);
            if (twin && twin.style.visibility !== "hidden")
              window.__tops.push(
                twin.shadowRoot.querySelector("[data-cp-twin-box]").style.top,
              );
            else if (!twin && !document.querySelector(`${card} iframe`))
              window.__tops.push("nothing");
            window.__look = requestAnimationFrame(look);
          };
          look();
        },
        [cardOf("a"), copyOf("a")],
      );
      for (let n = 0; n < 4; n += 1) await on.wheel(0, 120);
      await scrolledPast(frame, 60);
      await on.leave();
      const left = await on.rest("a");
      assert.ok(left.y > 0, `at rest at ${left.y}`);
      const said = await canvas.said(
        (each) => each.type === "scrolled" && each.key === "a" && each.scroll.y,
      );
      assert.equal(left.y, said.at(-1), "where its page last said it was");
      // One more frame, which the watch looks at first.
      const tops = await page.evaluate(async () => {
        await new Promise((done) => requestAnimationFrame(done));
        cancelAnimationFrame(window.__look);
        return window.__tops;
      });
      assert.ok(tops.length > 0, "its still copy was seen");
      assert.deepEqual(
        tops.filter((top) => ["", "0px", "nothing"].includes(top)),
        [],
        "drawn at the top, or not at all, meanwhile",
      );
      assert.equal(await on.count("dom-snapshot"), copies);
      await on.unchanged();

      // Live again it is there, and where the canvas put its new frame is not
      // said back. A message of the frame that went, heard late, moves nothing.
      const scrolls = await on.count("scrolled");
      frame = await on.reach("a");
      await scrolledTo(frame, left.y);
      assert.equal(await on.count("scrolled"), scrolls);
      await page.evaluate((live) => {
        window.__gone = document.querySelector(live).contentWindow;
      }, liveFrame("a"));
      await on.leave();
      assert.equal((await on.rest("a")).y, left.y);
      await page.evaluate(() => {
        const data = {
          type: "cp-plan-scrolled",
          scroll: { x: 0, y: 5, inner: [] },
        };
        const late = (source) =>
          window.dispatchEvent(new MessageEvent("message", { source, data }));
        // WebKit gives such a message no source.
        try {
          late(window.__gone);
        } catch {
          late(null);
        }
      });
      await frames(page);
      assert.equal((await on.rest("a")).y, left.y, "after a late message");

      // Scrolled back to its top, it stays there.
      frame = await on.reach("a");
      await scrolledTo(frame, left.y);
      const from = await canvas.heard();
      await on.wheel(0, -4_000);
      await scrolledTo(frame, 0);
      await canvas.untilSaid(
        "that it is at its top",
        (each) => each.type === "scrolled" && each.scroll.y === 0,
        null,
        from,
      );
      await on.leave();
      assert.equal((await on.rest("a")).y, 0);
      frame = await on.reach("a");
      assert.equal(await frame.evaluate(pageTop), 0);
      await on.unchanged();
    }));

  test(
    `${name}: two designs scrolled in quick succession, the second in its own list, each keep their place (#33435)`,
    withListWheel(engine, () =>
      scrolled(engine, { a: LONG, b: LONG }, async (on) => {
        const frame = await on.reach("a");
        await on.wheel(0, 120);
        await scrolledPast(frame, 40);
        const other = await on.reach("b", 45);
        await on.wheel(0, 120);
        await listPast(other, 41);
        await on.leave();
        const [a, b] = [await on.rest("a"), await on.rest("b")];
        assert.ok(a.y >= 40, `a at rest at ${a.y}`);
        assert.equal(a.list, 0);
        assert.equal(b.y, 0);
        assert.ok(b.list > 0, `b's list at rest at ${b.list}`);
        const again = await on.reach("b", 45);
        await listAt(again, b.list);
        assert.equal(await again.evaluate(pageTop), 0);
        await on.wheel(0, -400);
        await listAt(again, 0);
        await on.leave();
        assert.equal((await on.rest("b")).list, 0);
        await on.unchanged();
      }),
    ),
  );

  const KEPT = [
    [
      "that never finishes loading",
      LONG.replace(
        "<body>",
        '<body><img style="position:absolute" src="https://slow.test/a.png">',
      ),
    ],
    [
      "too large to say its page",
      LONG.replace("</body>", `<!--${"x".repeat(2_100_000)}--></body>`),
    ],
    [
      "that scrolls its body",
      LONG.replace(
        "<style>",
        "<style>html{height:100%;overflow:hidden}body{height:100%;overflow:auto}",
      ),
    ],
    [
      "that draws its lines late",
      `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}</style></head><body><p>First</p><script>addEventListener("load",()=>setTimeout(()=>document.body.insertAdjacentHTML("beforeend","<p>Line</p>".repeat(60)),1500))</script></body></html>`,
    ],
  ];
  const keepsPlace = ([what, html]) =>
    named(what, () =>
      scrolled(engine, { a: html }, async (on) => {
        let frame = await on.reach("a");
        await lines(frame, 61);
        await on.wheel(0, 120);
        await until(
          frame,
          "it to be scrolled",
          () => Math.max(scrollY, document.body.scrollTop) >= 100,
        );
        await on.leave();
        const rest = await on.rest("a");
        assert.ok(rest.y > 0, `at rest at ${rest.y}`);
        // And drawn there: its first line has gone up by as much.
        assert.ok(
          Math.abs(rest.drawn - rest.y) <= 1,
          `at ${rest.y}, drawn at ${rest.drawn}`,
        );
        // Live again and left untouched, twice: it is where it was.
        for (const round of ["once", "twice"]) {
          frame = await on.reach("a");
          await lines(frame, 61);
          await until(
            frame,
            `it at ${rest.y}, live again ${round}`,
            (y) => Math.max(scrollY, document.body.scrollTop) === y,
            rest.y,
          );
          await on.leave();
          assert.equal((await on.rest("a")).y, rest.y, round);
        }
      }),
    );
  const BODY = "that scrolls its body";
  test(
    `${name}: a design ${BODY}, only scrolled, keeps its place (#33435)`,
    withListWheel(engine, () =>
      keepsPlace(KEPT.find(([what]) => what === BODY)),
    ),
  );
  test(`${name}: a design that never finishes loading, is too large to say its page or draws its lines late, only scrolled, keeps its place (#33435)`, () => {
    // The longest first: two are open at once.
    const others = KEPT.filter(([what]) => what !== BODY).reverse();
    assert.equal(others.length, 3);
    return twoAtATime(others, keepsPlace);
  });

  test(`${name}: a design scrolled sideways keeps its place (#33435)`, () =>
    scrolled(
      engine,
      {
        a: LONG.replace(
          "<body>",
          `<body><div style="width:900px;height:30px;display:flex">${"<button style='width:100px'>Go</button>".repeat(9)}</div><script>document.querySelectorAll("button").forEach((button, n) => { button.onclick = () => { window.pressed = n; }; });</script>`,
        ),
      },
      async (on) => {
        let frame = await on.reach("a");
        await on.wheel(120, 0);
        await until(frame, "it to be scrolled", () => scrollX >= 100);
        await on.leave();
        const { x } = await on.rest("a");
        assert.ok(x > 0, `at rest at ${x}`);
        frame = await on.reach("a");
        await until(frame, `it at ${x}`, (at) => scrollX === at, x);
        await on.leave();
        assert.equal((await on.rest("a")).x, x);
        // Pressed at rest: what is drawn there is what is pressed.
        await on.click("a", 150, 15);
        frame = await on.reach("a");
        const pressed = await until(
          frame,
          "a button to be pressed",
          () => window.pressed !== undefined && [window.pressed],
        );
        assert.deepEqual(await pressed.jsonValue(), [
          Math.floor((x + 150) / 100),
        ]);
      },
    ));

  test(
    `${name}: a list drawn late keeps its place when its design is pressed to use it again (#33435)`,
    withListWheel(engine, () =>
      scrolled(
        engine,
        {
          a: AREA(
            "",
            `addEventListener("load",()=>setTimeout(()=>{area.innerHTML="${ROWS}";area.scrollTop=9999},600))`,
          ),
        },
        async (on, page, canvas) => {
          let frame = await on.reach("a", 60);
          await lines(frame, 41);
          // It starts at its end: scrolled up from there.
          await on.wheel(0, -300);
          await until(frame, "its list to be scrolled up", () => {
            const { scrollTop, scrollHeight, clientHeight } =
              document.getElementById("area");
            return scrollTop < scrollHeight - clientHeight - 250;
          });
          await on.leave();
          const { list } = await on.rest("a");
          assert.ok(list > 0, `at rest at ${list}`);
          const from = await canvas.heard();
          await on.click("a", 40, 200);
          frame = await canvas.frame("a");
          await lines(frame, 41);
          await listAt(frame, list);
          await until(
            page,
            `its page to say its list is at ${list}`,
            ([start, top]) =>
              window.__bridge
                .slice(start)
                .filter((each) => each.type === "dom-snapshot")
                .at(-1)?.scroll.inner[0]?.top === top,
            [from, list],
          );
        },
      ),
    ),
  );

  test(`${name}: a design left scrolled, whose script scrolls it at a click on its still copy, stays where the script put it (#33435)`, () =>
    scrolled(
      engine,
      {
        a: LONG.replace(
          "</body>",
          '<script>addEventListener("click",()=>scrollTo(0,900))</script></body>',
        ),
        b: LONG,
      },
      async (on) => {
        const frame = await on.reach("a");
        await on.wheel(0, 400);
        await scrolledPast(frame, 400);
        await on.click("b");
        await on.leave();
        assert.equal((await on.rest("a")).y, 400);
        await on.click("a");
        await scrolledPast(await on.reach("a"), 900);
        await on.click("b");
        await on.leave();
        assert.equal((await on.rest("a")).y, 900);
      },
    ));

  test(`${name}: a design whose script draws 0.7 s after it opens, or that waits for a picture, keeps its finished copy and its place when it is clicked and left before it has drawn (#33435)`, () =>
    twoAtATime(
      [
        ["whose script draws 0.7 s after it opens", false],
        ["that waits for a picture", true],
      ],
      ([when, held]) =>
        named(when, () =>
          scrolled(
            engine,
            {
              a: `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}</style></head><body>${held ? HELD : ""}<div id="m"><p>Loading</p></div><script>const draw=()=>{m.innerHTML=Array.from({length:60},(_,i)=>"<p>Drawn line "+(i+1)+"</p>").join("")};${held ? 'addEventListener("load",draw)' : "setTimeout(draw,700)"}</script></body></html>`,
              b: LONG,
              c: LONG,
            },
            async (on, page, canvas) => {
              /** Its finished copy, where the person left it. */
              const kept = async (when) => {
                const { y } = await on.rest("a");
                const drawn = await canvas.copy(
                  "a",
                  (root) => root.querySelectorAll("p").length,
                );
                assert.deepEqual([y, drawn], [400, 60], when);
              };
              const frame = await on.reach("a");
              await lines(frame, 60);
              assert.equal(
                await frame.evaluate(
                  () => document.querySelectorAll("p").length,
                ),
                60,
              );
              await on.wheel(0, 400);
              await scrolledPast(frame, 400);
              await on.click("b");
              await on.leave();
              await kept("left once drawn");
              if (held) on.hold();
              const from = await canvas.heard();
              await on.click("a");
              // It has said the page it has so far, the click made again there.
              if (held)
                await canvas.untilSaid(
                  "what a has so far",
                  (each) =>
                    each.key === "a" &&
                    each.type === "dom-snapshot" &&
                    !each.settled,
                  null,
                  from,
                );
              await on.click("b");
              await on.click("c");
              await on.leave();
              await kept("left before it has drawn");
              on.answer();
              await on.reach("c");
              await on.leave();
              await kept("its picture answered");
            },
          ),
        ),
    ));

  test(`${name}: a design rested on or clicked, scrolled and left before it has ever drawn is prepared after all, at the place it was left (#33435)`, () =>
    twoAtATime(["rested on", "clicked"], (how) =>
      named(how, () =>
        scrolled(
          engine,
          {
            a: `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}</style></head><body>${HELD}<div id="m">${"<p>Words</p>".repeat(40)}</div><script>addEventListener("load",()=>m.insertAdjacentHTML("beforeend","<p>Drawn late</p>"))</script></body></html>`,
            b: LONG,
          },
          async (on, page, canvas) => {
            if (how === "clicked") await on.click("a", 40, 200);
            const frame = await on.reach("a");
            await on.wheel(0, 400);
            await scrolledPast(frame, 400);
            assert.equal(
              await frame.evaluate(() => document.readyState),
              "interactive",
              "it still waits for its picture",
            );
            await on.click("b");
            await canvas.live("b");
            on.answer();
            await canvas.untilCopy("a", "its late line", (root) =>
              root.textContent.includes("Drawn late"),
            );
            assert.equal((await on.rest("a")).y, 400);
          },
          { held: true },
        ),
      ),
    ));

  test(
    `${name}: a list still loading whose scrollbar the person drags stays where they dragged it (#33435)`,
    withListWheel(engine, () =>
      scrolled(
        engine,
        {
          a: `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}#area{height:240px;overflow-y:scroll}#area::-webkit-scrollbar{width:14px}#area::-webkit-scrollbar-thumb{background:#888}</style></head><body>${HELD}<div id="area">${"<p>Row</p>".repeat(30)}</div><script>addEventListener("load",()=>area.insertAdjacentHTML("beforeend","<p>Row</p>".repeat(30)))</script></body></html>`,
          b: LONG,
        },
        async (on, page, canvas) => {
          let frame = await on.reach("a", 100);
          await lines(frame, 60);
          assert.equal(
            await frame.evaluate(() => document.querySelectorAll("p").length),
            60,
          );
          await on.wheel(0, 1_200);
          await listPast(frame, 1_200);
          await on.click("b");
          assert.equal((await on.rest("a")).list, 1_200);
          // Half its rows are there: as far down as they go, its place owed.
          on.hold();
          const from = await canvas.heard();
          frame = await on.reach("a", 100);
          assert.equal(await listTop(frame), 660);
          const box = await canvas.box("a");
          const px = box.width / 300;
          const bar = box.x + 293 * px;
          await page.mouse.move(bar, box.y + 210 * px);
          await page.mouse.down();
          await page.mouse.move(bar, box.y + 110 * px, { steps: 5 });
          await page.mouse.up();
          // Once the whole drag has arrived: 100 px up a 240 px track, for
          // 900 px of rows, is 375 px from the 660 it was at.
          const left = 285;
          await listAt(frame, left);
          assert.equal(
            await frame.evaluate(() => document.querySelectorAll("p").length),
            30,
          );
          on.answer();
          await lines(frame, 60);
          assert.equal(
            await frame.evaluate(() => document.querySelectorAll("p").length),
            60,
          );
          // Until it has said its settled DOM, which is when a place is given
          // back.
          await until(
            page,
            `its page to settle with its list at ${left}`,
            ([start, top]) => {
              const said = window.__bridge
                .slice(start)
                .filter((each) => each.type === "dom-snapshot")
                .at(-1);
              return said?.settled && said.scroll.inner[0]?.top === top;
            },
            [from, left],
          );
          assert.equal(await listTop(frame), left);
        },
        { launch: { ignoreDefaultArgs: ["--hide-scrollbars"] } },
      ),
    ),
  );

  test(
    `${name}: a list that starts at its end stays at the top a person scrolled it to (#33435)`,
    withListWheel(engine, () =>
      scrolled(
        engine,
        { a: AREA(ROWS, 'addEventListener("load",()=>{area.scrollTop=9999})') },
        async (on, page, canvas) => {
          let frame = await on.reach("a", 60);
          await listPast(frame, 501);
          await on.wheel(0, -4_000);
          await listAt(frame, 0);
          for (const round of ["once", "twice"]) {
            await on.leave();
            assert.equal((await on.rest("a")).list, 0, round);
            const from = await canvas.heard();
            frame = await on.reach("a", 60);
            await on.settled(from);
            await listAt(frame, 0);
          }
        },
      ),
    ),
  );

  test(`${name}: a design the pointer moves onto just as another zoom shows goes live; one a wheel brings under a still pointer rests until the pointer moves a pixel (#33435)`, () =>
    stage(
      engine,
      // Its clock is the test's: a page of its own.
      { width: 1280, height: 800, alone: true },
      async (canvas, page) => {
        // Wider than the window at 100%, so that a wheel has room to pan.
        await new Scrolled(canvas, page).open(
          Object.fromEntries([..."abcde"].map((key) => [key, `<p>${key}</p>`])),
        );
        // Told as the new scale is on screen, before anything else runs.
        await page.evaluate((card) => {
          const canvas = document.querySelector('[data-testid="plan-canvas"]');
          new MutationObserver((_, seen) => {
            seen.disconnect();
            const box = document.querySelector(card).getBoundingClientRect();
            canvas.dispatchEvent(
              new PointerEvent("pointermove", {
                bubbles: true,
                pointerType: "mouse",
                clientX: box.x + 40,
                clientY: box.y + 60,
              }),
            );
          }).observe(canvas, { attributeFilter: ["data-scale"] });
          window.__view.update((view) => ({ ...view, scale: 0.5 }));
        }, cardOf("c"));
        await canvas.live("c");
        // Still, between two designs. The wheel brings the second under it.
        await canvas.view({ scale: 1, x: 0, y: 0 });
        await page.clock.install();
        const { x, y } = await canvas.box("b");
        await page.mouse.move(x - 20, y + 60);
        for (let n = 0; n < 5; n += 1) await page.mouse.wheel(20, 0);
        await until(
          page,
          "the wheel to pan the canvas",
          ([card, left]) =>
            document.querySelector(card).getBoundingClientRect().x < left,
          [cardOf("b"), x - 90],
        );
        await page.clock.runFor(3_000);
        // (The one the pointer left is at rest too, if the wheel came late.)
        assert.ok(!(await canvas.framed()).includes("b"), "live by a wheel");
        await page.mouse.move(x - 19, y + 60);
        await canvas.live("b");
      },
    ));

  test(
    `${name}: a list put back to its top stays there when another is scrolled after it (#33435)`,
    withListWheel(engine, () =>
      scrolled(
        engine,
        {
          a: AREA(ROWS, "area.scrollTop=9999").replace(
            "<p>Below</p>",
            `<div id="other" style="height:100px;overflow:auto">${ROWS}</div>`,
          ),
        },
        async (on, page, canvas) => {
          const otherPast = (frame) =>
            until(
              frame,
              "its other list past 90",
              () => document.getElementById("other").scrollTop >= 90,
            );
          let frame = await on.reach("a", 60);
          await on.wheel(0, -4_000);
          await listAt(frame, 0);
          const box = await canvas.box("a");
          await page.mouse.move(box.x + 60, box.y + 200);
          await on.wheel(0, 90);
          await otherPast(frame);
          await on.leave();
          await on.rest("a");
          frame = await on.reach("a", 60);
          await otherPast(frame);
          await listAt(frame, 0);
        },
      ),
    ),
  );

  test(
    `${name}: a list drawn anew after it was scrolled is not put back where it was (#33435)`,
    withListWheel(engine, () =>
      scrolled(
        engine,
        {
          a: AREA(
            ROWS,
            'window.redraw=()=>{area.outerHTML=area.outerHTML.replaceAll("Row","New");document.body.style.height="600px"}',
          ),
        },
        async (on, page, canvas) => {
          let frame = await on.reach("a", 60);
          await on.settled();
          await on.wheel(0, 120);
          await listPast(frame, 120);
          await canvas.untilSaid(
            "that it is scrolled",
            (each) => each.type === "scrolled",
          );
          // It makes the page taller too, which is always said.
          let from = await canvas.heard();
          await frame.evaluate(() => window.redraw());
          // No scroll is heard from the new list: the page says it stands at its
          // top, whatever the canvas has kept by now.
          await until(
            page,
            "its page to say that its list is at its top",
            (start) => {
              const { place } =
                window.__bridge
                  .slice(start)
                  .filter((each) => each.type === "dom-snapshot")
                  .at(-1) ?? {};
              return place && !(place.inner[0]?.top > 0);
            },
            from,
          );
          await on.leave();
          assert.equal((await on.rest("a")).list, 0);
          from = await canvas.heard();
          frame = await on.reach("a", 60);
          await on.settled(from);
          await listAt(frame, 0);
        },
      ),
    ),
  );

  test(`${name}: what is fixed in a design at rest draws nothing and takes no press outside its card, whatever the canvas does (#33435)`, () =>
    stage(engine, { width: 1000, height: 700 }, async (canvas, page) => {
      const ALL =
        "display:block!important;visibility:visible!important;opacity:1!important;position:fixed!important;inset:-1000px!important;margin:0!important;max-width:none!important;max-height:none!important;width:3000px!important;height:3000px!important;z-index:2147483647!important;pointer-events:auto!important;background:rgb(255,0,255)!important;clip-path:none!important";
      const html = `<!doctype html><html><head><style>.x,.x::before{content:"";${ALL}}</style></head><body><div class="x"></div><div style="${ALL}">x</div></body></html>`;
      // Pixels of its colour in its card and outside it, and what else than
      // its card a press outside it finds.
      const cardAt = async () =>
        JSON.stringify(await canvas.boxOf(copyOf("h")));
      const look = async () => {
        // The canvas may still be moving: a picture it moved in is taken anew.
        let png, before;
        do {
          await frames(page);
          before = await cardAt();
          png = (await page.screenshot()).toString("base64");
        } while ((await cardAt()) !== before);
        return page.evaluate(
          async ([b64, copy]) => {
            const twin = document.querySelector(copy);
            const card = twin.getBoundingClientRect();
            const image = new Image();
            image.src = `data:image/png;base64,${b64}`;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = image.width;
            canvas.height = image.height;
            const context = canvas.getContext("2d");
            context.drawImage(image, 0, 0);
            const { data } = context.getImageData(
              0,
              0,
              image.width,
              image.height,
            );
            const within = (x, y) =>
              x >= card.left - 2 &&
              x <= card.right + 2 &&
              y >= card.top - 2 &&
              y <= card.bottom + 2;
            const found = { inside: 0, outside: 0, pressed: 0 };
            for (let y = 0; y < image.height; y += 1)
              for (let x = 0; x < image.width; x += 1) {
                const at = 4 * (y * image.width + x);
                if (data[at] > 200 && data[at + 1] < 60 && data[at + 2] > 200)
                  found[within(x, y) ? "inside" : "outside"] += 1;
                if (x % 25 === 0 && y % 25 === 0 && !within(x, y))
                  if (twin.contains(document.elementFromPoint(x, y)))
                    found.pressed += 1;
              }
            return found;
          },
          [png, copyOf("h")],
        );
      };
      for (const touch of [false, true]) {
        const pages = [
          // A touch screen keeps one design live, the first of those as much in
          // view: this one, so the other is at rest.
          [
            "n",
            "<!doctype html><html><body>Next</body></html>",
            { x: 640, y: 200 },
          ],
          ["h", html, { x: 300, y: 200 }],
        ].map(([key, html, placement]) => ({
          key,
          title: key,
          html,
          placement,
          viewport: { width: 300, height: 200 },
        }));
        const config = { pool: 0, budget: 1, touch, movable: true, pages };
        // Nowhere near a card: the pointer stays where the last round left it.
        await page.mouse.move(999, 699);
        await canvas.mount(config);
        await seen(page, settledTwin("h"));
        const check = async (state) => {
          const { inside, outside, pressed } = await look();
          const where = `${touch ? "touch" : "mouse"}, ${state}`;
          assert.ok(inside > 0, `${where}: nothing drawn`);
          assert.deepEqual(
            { outside, pressed },
            { outside: 0, pressed: 0 },
            where,
          );
        };
        await check("at rest");
        await canvas.view({ scale: 0.6, x: 90, y: 70 });
        await check("zoomed out");
        if (touch) continue;
        await page.mouse.move(500, 60);
        await page.keyboard.down("Control");
        await page.mouse.wheel(0, -120);
        await check("in a zoom");
        await page.keyboard.up("Control");
        await page.mouse.wheel(30, 20);
        await check("in a pan");
        const handle = await canvas.boxOf(`${cardOf("h")} .cpc-label-handle`);
        await page.mouse.move(
          handle.x + handle.width / 2,
          handle.y + handle.height / 2,
        );
        await page.mouse.down();
        await page.mouse.move(handle.x + 60, handle.y + 90, { steps: 4 });
        await seen(page, `${cardOf("h")}[data-lifted]`);
        await check("lifted");
        await page.mouse.up();
        // Its frame over it, as while it is edited.
        await canvas.update({
          ...config,
          pages: pages.map((each) => ({
            ...each,
            pinnedLive: each.key === "h",
          })),
        });
        await seen(page, `${cardOf("h")}[data-revealed="true"]`);
        await check("pinned");
      }
      assert.equal(
        await page.evaluate(() => document.querySelector(":modal")),
        null,
      );
    }));

  /** Where `ids` are in design `a`, from its card's corner, at rest or live. */
  const places = (where, ids) =>
    where.evaluate(
      ([copy, all]) => {
        const twin = document.querySelector(copy);
        const from = twin?.getBoundingClientRect() ?? { x: 0, y: 0 };
        return all.map((id) => {
          const { x, y, width, height } = (twin?.shadowRoot ?? document)
            .querySelector(`#${id}`)
            .getBoundingClientRect();
          return [
            id,
            ...[x - from.x, y - from.y, width, height].map(Math.round),
          ];
        });
      },
      [copyOf("a"), ids],
    );

  test(`${name}: what is fixed to a design's screen stands at rest where it does live, scrolled or not (#33435)`, () =>
    scrolled(
      engine,
      {
        a: `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}#sticky{position:sticky;top:0;height:20px}#top{position:fixed;top:20px;left:0;right:0;height:20px}#bar{position:fixed;bottom:0;left:0;right:0;height:24px}#add{position:fixed;right:10px;bottom:34px;width:20px;height:20px}#dialog{position:fixed;inset:0;margin:auto;width:100px;height:60px}#wide{width:900px}</style></head><body><div id="sticky"></div>${"<p>Line</p>".repeat(40)}<div id="wide">Wide</div><div id="top"></div><div id="bar"></div><div id="add"></div><div id="dialog"></div></body></html>`,
      },
      async (on, page) => {
        const FIXED = ["sticky", "top", "bar", "add", "dialog"];
        const past = (frame) =>
          until(
            frame,
            "it to be scrolled both ways",
            () => scrollX >= 150 && scrollY >= 200,
          );
        const untouched = await places(page, FIXED);
        let frame = await on.reach("a");
        assert.deepEqual(untouched, await places(frame, FIXED));
        await on.wheel(150, 200);
        await past(frame);
        await on.leave();
        const { x, y } = await on.rest("a");
        assert.ok(x >= 150 && y >= 200, `at rest at ${x}, ${y}`);
        const left = await places(page, FIXED);
        frame = await on.reach("a");
        await past(frame);
        assert.deepEqual(left, await places(frame, FIXED));
      },
    ));

  test(`${name}: a design at rest is laid out on its screen, as it is live (#33435)`, () =>
    scrolled(
      engine,
      {
        a: `<!doctype html><html><head><style>html,body{height:100%;margin:0}#app{height:100%}#app::after{content:"";display:block;height:900px}#foot{position:absolute;left:0;right:0;bottom:0;height:40px}@property --lead{syntax:"*";inherits:false}#rule{--lead:44px;line-height:var(--lead,20px)}#rule b{display:block;line-height:var(--lead,20px)}#wide{height:20px;@media (max-width:1000px){height:50px}}</style></head><body><div id="app"><div id="wide"></div><div id="rule"><b id="inner">Rule</b></div></div><div id="foot"></div></body></html>`,
      },
      async (on, page) => {
        const LAID = ["app", "wide", "rule", "inner", "foot"];
        const rest = await places(page, LAID);
        assert.deepEqual(rest, await places(await on.reach("a"), LAID));
      },
    ));

  test(`${name}: a design as tall as its screen whose body hides what runs past its side is drawn at rest where it was scrolled to (#33435)`, () =>
    scrolled(
      engine,
      {
        a: `<!doctype html><html><head><style>html,body{height:100%;margin:0}body{overflow-x:hidden}div{contain:paint;overflow:hidden;text-align:right}p{height:90px;margin:0}p:nth-child(3n){background:#c00}p:nth-child(3n+1){background:#0a0}p:nth-child(3n+2){background:#00c}</style></head><body><div>${"<p>Row</p>".repeat(20)}</div></body></html>`,
      },
      async (on, page, canvas) => {
        // Its colours alone, clear of its words and of the card's edges.
        const drawn = async () => {
          const box = await canvas.box("a");
          const clip = {
            x: Math.round(box.x) + 60,
            y: Math.round(box.y) + 60,
            width: 100,
            height: 200,
          };
          return (await page.screenshot({ clip })).toString("base64");
        };
        const frame = await on.reach("a");
        await on.wheel(0, 700);
        await scrolledPast(frame, 700);
        const live = await drawn();
        await on.leave();
        assert.ok((await on.rest("a")).y >= 700);
        assert.ok((await drawn()) === live, "drawn at rest as it was live");
      },
    ));

  test(`${name}: a design with no height of its own is at rest as tall as it is live, with what is placed from its bottom or loads late (#33435)`, () =>
    stage(engine, { width: 1280, height: 1400 }, async (canvas, page) => {
      let answer;
      const asked = new Promise((resolve) => {
        answer = resolve;
      });
      const picture = {
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="250"/>',
      };
      // Held the first time only: it may be asked for again.
      let asks = 0;
      await page.route("**/late.svg", (route) =>
        ++asks === 1 ? answer(route) : route.fulfill(picture),
      );
      const start = "<!doctype html><html><body style='margin:0'>";
      const designs = {
        first: `${start}<p>First</p></body></html>`,
        below: `${start}<h1 style="margin:0;height:60px">Title</h1><div id="mark" style="position:absolute;top:900px;height:20px;width:50px"></div></body></html>`,
        every: `${start}<style>div{padding:24px;border:1px solid;max-width:200px;margin:0 auto;contain:paint}</style><div style="height:600px"></div><div id="mark" style="height:20px"></div></body></html>`,
        fixed: `<!doctype html><html><body style="margin:24px;position:fixed"><p style="margin:0;height:1700px">One</p><p id="mark" style="margin:0;height:20px">Two</p></body></html>`,
        foot: `${start}<div style="height:640px"></div><div id="mark" style="position:absolute;bottom:0;left:0;right:0;height:40px"></div></body></html>`,
        late: `${start}<img id="mark" src="https://late.invalid/late.svg" style="display:block;width:100%"></body></html>`,
      };
      await canvas.mount({
        pool: 0,
        // All near enough to the view to be drawn, however tall they get.
        pages: Object.entries(designs).map(([key, html], index) => ({
          key,
          title: key,
          html,
          placement: { x: (index % 3) * 1280, y: index < 3 ? 0 : 1400 },
        })),
      });
      await (await asked).fulfill(picture);
      await until(
        page,
        "the card to grow with its late picture",
        (copy) => {
          const twin = document.querySelector(copy);
          const mark = twin?.shadowRoot.querySelector("#mark");
          return (
            mark?.offsetHeight > 500 && twin.offsetHeight >= mark.offsetHeight
          );
        },
        copyOf("late"),
      );
      // The copies are drawn a few a frame.
      await until(
        page,
        "every copy",
        (count) =>
          document.querySelectorAll('[data-testid="plan-canvas-twin"]')
            .length === count,
        Object.keys(designs).length,
      );
      for (const key of ["below", "every", "fixed", "foot"]) {
        // At rest, then in a frame as tall as the card, as the canvas gives it
        // live.
        const [rest, live] = await page.evaluate(
          async ([copy, html]) => {
            const twin = document.querySelector(copy);
            const from = twin.getBoundingClientRect();
            const mark = twin.shadowRoot
              .querySelector("#mark")
              .getBoundingClientRect();
            const height = Math.round(from.height);
            const frame = document.createElement("iframe");
            frame.style.cssText = `border:0;position:fixed;top:0;left:0;width:${from.width}px;height:${height}px`;
            frame.srcdoc = html;
            const loaded = new Promise((done) => (frame.onload = done));
            document.body.append(frame);
            await loaded;
            const { document: doc } = frame.contentWindow;
            const at = doc.querySelector("#mark").getBoundingClientRect();
            const need = Math.max(
              doc.documentElement.offsetHeight,
              doc.documentElement.scrollHeight,
              doc.body.scrollHeight +
                2 * parseFloat(getComputedStyle(doc.body).marginTop),
            );
            frame.remove();
            return [
              [height, mark.x - from.x, mark.y - from.y, mark.height],
              [need, at.x, at.y, at.height],
            ].map((all) => all.map(Math.round));
          },
          [copyOf(key), designs[key]],
        );
        assert.deepEqual(rest, live, key);
      }
    }));

  test(`${name}: the design being edited keeps its frame and what was typed in it while others come and go (#33435)`, () =>
    scrolled(
      engine,
      {
        a: LONG.replace("<body>", '<body><input id="name">'),
        b: LONG,
        c: LONG,
      },
      async (on, page) => {
        const frame = await on.reach("a");
        await frame.locator("#name").click();
        await page.keyboard.type("Ada");
        const own = await page.$(`${cardOf("a")} iframe`);
        await frame.evaluate(() => {
          window.same = true;
        });
        const kept = async (when) => {
          assert.ok(await own.evaluate((element) => element.isConnected), when);
          assert.deepEqual(
            await frame.evaluate(() => [
              window.same,
              document.querySelector("#name").value,
            ]),
            [true, "Ada"],
            when,
          );
        };
        for (const [key, left] of [
          ["b", null],
          ["c", "b"],
          ["b", "c"],
        ]) {
          await on.reach(key);
          if (left) await on.rest(left);
          await kept(`${key} live`);
        }
        await on.leave();
        await kept("left");
      },
      { pinned: "a" },
    ));

  test(
    `${name}: a list that moves itself while nobody uses it keeps the person's place (#33435)`,
    withListWheel(engine, () =>
      scrolled(
        engine,
        {
          a: AREA(
            ROWS,
            'window.reply=()=>{area.insertAdjacentHTML("beforeend","<p>Reply</p>");area.scrollTop=9999}',
          ),
        },
        async (on, page, canvas) => {
          let frame = await on.reach("a", 60);
          await on.wheel(0, 120);
          await listPast(frame, 120);
          await on.leave();
          const { list } = await on.rest("a");
          const from = await canvas.heard();
          frame = await on.reach("a", 60);
          await on.settled(from);
          await listAt(frame, list);
          // Its own doing, once settled, and the canvas hears where it stands.
          await frame.evaluate(() => window.reply());
          await until(
            page,
            "its page to say that its list has moved",
            (top) =>
              window.__bridge
                .filter((each) => each.type === "dom-snapshot")
                .at(-1)?.scroll.inner[0]?.top > top,
            list,
          );
          await on.leave();
          await on.rest("a");
          frame = await on.reach("a", 60);
          await listAt(frame, list);
        },
      ),
    ),
  );

  test(`${name}: a design that scrolls itself after a wheel the canvas took is not kept there (#33435)`, () =>
    scrolled(
      engine,
      { a: LONG.replace("<style>", "<style>html{overflow:hidden}") },
      async (on, page, canvas) => {
        const frame = await on.reach("a");
        await on.settled();
        await on.wheel(0, 40);
        await canvas.untilSaid(
          "that the canvas takes the wheel",
          (each) => each.owner === "canvas",
        );
        await frame.evaluate(
          () =>
            new Promise((done) => {
              addEventListener("scroll", () => requestAnimationFrame(done), {
                once: true,
              });
              scrollTo(0, 300);
            }),
        );
        // The canvas holds its designs while it pans, and the first move after
        // a wheel is not one to it.
        await seen(page, '[data-testid="plan-canvas"][data-settled="true"]');
        await page.mouse.move(1278, 799);
        await on.leave();
        assert.equal((await on.rest("a")).y, 0);
        assert.equal(await on.count("scrolled"), 0);
      },
    ));
}
