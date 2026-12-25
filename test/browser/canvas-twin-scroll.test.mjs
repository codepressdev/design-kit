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

import { chromium, webkit } from "@playwright/test";

import { withListWheel } from "../helpers/list-wheel.mjs";
import { mount, settledTwin } from "../helpers/twin-canvas.mjs";

const LONG = `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}#area{height:90px;overflow:auto}</style></head><body><div id="area">${"<p>Inner</p>".repeat(20)}</div>${Array.from({ length: 60 }, (_, i) => `<p>Line ${i + 1}</p>`).join("")}</body></html>`;

const HELD = `<img alt="" src="https://held.test/a.svg" style="position:absolute">`;

/** Designs in a pool of one, and what is done and seen with a mouse. One may be
 *  held live, as the one being edited is (`pinned`). */
async function scrolling(engine, designs, run, pinned, launch) {
  const { held = false, ...options } = launch ?? {};
  const browser = await engine.launch(options);
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    // A design with `HELD` in it loads for as long as this picture is held.
    let answer = () => {};
    let answered = Promise.resolve();
    const hold = () => {
      answered = new Promise((resolve) => (answer = resolve));
    };
    await page.route("https://held.test/**", async (route) => {
      await answered;
      await route.fulfill({ contentType: "image/svg+xml", body: "<svg/>" });
    });
    if (held) hold();
    await page.addInitScript(() => {
      if (window !== window.top) return;
      window.__said = [];
      window.addEventListener("message", (event) => {
        const frame = [...document.querySelectorAll("iframe")].find(
          (each) => each.contentWindow === event.source,
        );
        const type = String(event.data?.type);
        if (/scrolled|dom-snapshot|changed|wheel/.test(type))
          window.__said.push({
            type,
            key: frame?.closest("[data-page-key]")?.dataset.pageKey,
            scroll: event.data.scroll,
            place: event.data.place,
            settled: event.data.settled,
            changed: event.data.changed,
            owner: event.data.owner,
          });
      });
    });
    const viewport = { width: 300, height: 300 };
    await mount(page, {
      pool: 1,
      pages: Object.entries(designs).map(([key, html]) => ({
        key,
        title: key,
        html,
        viewport,
        pinnedLive: key === pinned,
      })),
    });
    const live = (key) =>
      page.waitForSelector(
        `[data-page-key="${key}"][data-revealed="true"] iframe`,
      );
    const boxOf = (key) =>
      page.locator(`[data-page-key="${key}"]`).boundingBox();
    /** Rests the pointer on a design, over its lines or its scroll area. */
    const reach = async (key, y = 200) => {
      const box = await boxOf(key);
      await page.mouse.move(box.x + 40, box.y + y);
      await page.mouse.move(box.x + 44, box.y + y);
      const frame = await (await live(key)).contentFrame();
      // Drawn over its still copy, two frames later: a wheel before that can
      // be lost on a slow machine.
      await page.waitForFunction(
        (k) =>
          document.querySelector(
            `[data-page-key="${k}"] [data-testid="plan-canvas-twin"]`,
          )?.style.visibility === "hidden",
        key,
      );
      return frame;
    };
    const leave = () => page.mouse.move(1279, 799);
    /** Waits until it is at rest, then how far its still copy is scrolled. */
    const still = async (key) => {
      await page.waitForFunction(
        (k) =>
          !document.querySelector(`[data-page-key="${k}"] iframe`) &&
          document.querySelector(
            `[data-page-key="${k}"] [data-testid="plan-canvas-twin"]`,
          )?.style.visibility !== "hidden",
        key,
      );
      return page.evaluate((k) => {
        const root = document.querySelector(
          `[data-page-key="${k}"] [data-testid="plan-canvas-twin"]`,
        ).shadowRoot;
        return {
          // The page's own place, and its body's when that is what scrolls.
          y:
            Math.abs(
              parseFloat(
                root.querySelector("[data-cp-twin-box]").style.top || "0",
              ),
            ) + root.querySelector("cp-page-body").scrollTop,
          drawn:
            root.host.getBoundingClientRect().top -
            root
              .querySelector("cp-page-body p, cp-page-body div")
              ?.getBoundingClientRect().top,
          x: -parseFloat(
            root.querySelector("[data-cp-twin-box]").style.left || "0",
          ),
          inner: root.querySelector("#area")?.scrollTop ?? 0,
        };
      }, key);
    };
    const lastSaid = (key) =>
      page.evaluate(
        (k) =>
          window.__said
            .filter(
              (each) => each.type === "cp-plan-scrolled" && each.key === k,
            )
            .at(-1)?.scroll ?? null,
        key,
      );
    const count = (type) =>
      page.evaluate(
        (t) => window.__said.filter((each) => each.type === t).length,
        type,
      );
    const at = (frame, y) =>
      frame.waitForFunction((least) => window.scrollY >= least, y);

    await run({
      page,
      reach,
      leave,
      still,
      lastSaid,
      count,
      at,
      boxOf,
      hold,
      answer: () => answer(),
    });
  } finally {
    await browser.close();
  }
}

for (const [name, engine] of [
  ["Chromium", chromium],
  ["WebKit", webkit],
]) {
  test(`${name}: a design only scrolled keeps its place at rest and once live again, however soon the pointer leaves it, and is not held as changed (#33435)`, () =>
    scrolling(engine, { a: LONG, b: LONG }, async (canvas) => {
      const { page, reach, leave, still, lastSaid, count, at, boxOf } = canvas;
      // Its page has settled, so nothing but the scroll is left to say.
      let frame = await reach("a");
      await page.waitForFunction(() =>
        window.__said.some((each) => each.settled === true),
      );
      const copies = await count("cp-plan-dom-snapshot");
      // Left while it still scrolls. Each drawn frame is watched: no still
      // copy at the top is ever seen.
      await page.evaluate(() => {
        window.__tops = [];
        const look = () => {
          const box = document.querySelector('[data-page-key="a"]');
          const twin = box.querySelector('[data-testid="plan-canvas-twin"]');
          if (twin && twin.style.visibility !== "hidden")
            window.__tops.push(
              twin.shadowRoot.querySelector("[data-cp-twin-box]").style.top,
            );
          window.__look = requestAnimationFrame(look);
        };
        look();
      });
      for (let n = 0; n < 4; n += 1) await page.mouse.wheel(0, 120);
      await at(frame, 60);
      await leave();
      const left = await still("a");
      assert.ok(left.y > 0, `at rest at ${left.y}`);
      assert.equal(left.y, (await lastSaid("a")).y);
      const tops = await page.evaluate(() => {
        cancelAnimationFrame(window.__look);
        return window.__tops;
      });
      assert.deepEqual(
        tops.filter((top) => top === "" || top === "0px"),
        [],
      );
      assert.equal(await count("cp-plan-dom-snapshot"), copies);
      assert.equal(
        await page.evaluate(() =>
          window.__said.some((each) => each.changed === true),
        ),
        false,
      );

      // A message of the frame that went, heard late, moves nothing. Nor is
      // where the canvas put its new frame said back to it.
      const said = await count("cp-plan-scrolled");
      frame = await reach("a");
      await frame.waitForFunction((y) => window.scrollY === y, left.y);
      assert.equal(await count("cp-plan-scrolled"), said);
      await page.evaluate(() => {
        window.__gone = document.querySelector(
          '[data-page-key="a"] iframe',
        ).contentWindow;
      });
      await leave();
      assert.equal((await still("a")).y, left.y);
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
      assert.equal((await still("a")).y, left.y);

      // Scrolled back to its top, it stays there.
      frame = await reach("a");
      await frame.waitForFunction((y) => window.scrollY === y, left.y);
      await page.mouse.wheel(0, -4_000);
      await frame.waitForFunction(() => window.scrollY === 0);
      await page.waitForFunction(
        () =>
          window.__said
            .filter((each) => each.type === "cp-plan-scrolled")
            .at(-1)?.scroll.y === 0,
      );
      await leave();
      assert.equal((await still("a")).y, 0);
      frame = await reach("a");
      assert.equal(await frame.evaluate(() => window.scrollY), 0);
      assert.equal(
        await page.evaluate(() =>
          window.__said.some((each) => each.changed === true),
        ),
        false,
      );
    }));

  test(
    `${name}: two designs scrolled in quick succession, the second in its own list, each keep their place (#33435)`,
    withListWheel(engine, () =>
      scrolling(engine, { a: LONG, b: LONG }, async (canvas) => {
        const { page, reach, leave, still, at, boxOf } = canvas;
        const frame = await reach("a");
        await page.mouse.wheel(0, 120);
        await at(frame, 40);
        const other = await reach("b", 45);
        await page.mouse.wheel(0, 120);
        await other.waitForFunction(
          () => document.getElementById("area").scrollTop > 40,
        );
        await leave();
        const [a, b] = [await still("a"), await still("b")];
        assert.ok(a.y >= 40, `a at rest at ${a.y}`);
        assert.equal(a.inner, 0);
        assert.equal(b.y, 0);
        assert.ok(b.inner > 0, `b's area at rest at ${b.inner}`);
        const again = await reach("b");
        await again.waitForFunction(
          (top) => document.getElementById("area").scrollTop === top,
          b.inner,
        );
        assert.equal(await again.evaluate(() => window.scrollY), 0);
        const inB = await boxOf("b");
        await page.mouse.move(inB.x + 40, inB.y + 45);
        await page.mouse.wheel(0, -400);
        await again.waitForFunction(
          () => document.getElementById("area").scrollTop === 0,
        );
        await leave();
        assert.equal((await still("b")).inner, 0);
        assert.equal(
          await page.evaluate(() =>
            window.__said.some((each) => each.changed === true),
          ),
          false,
        );
      }),
    ),
  );

  for (const [what, html] of [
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
  ])
    test(
      `${name}: a design ${what}, only scrolled, keeps its place (#33435)`,
      (what === "that scrolls its body" ? withListWheel : (_, run) => run)(
        engine,
        () =>
          scrolling(
            engine,
            { a: html },
            async ({ page, reach, leave, still }) => {
              const top = (frame) =>
                frame.evaluate(() =>
                  Math.max(scrollY, document.body.scrollTop),
                );
              const long = (frame) =>
                frame.waitForFunction(
                  () => document.body.querySelectorAll("p").length > 60,
                );
              let frame = await reach("a");
              await long(frame);
              await page.mouse.wheel(0, 120);
              await frame.waitForFunction(
                () => Math.max(scrollY, document.body.scrollTop) >= 100,
              );
              await leave();
              const rest = await still("a");
              assert.ok(rest.y > 0, `at rest at ${rest.y}`);
              // And drawn there: its first line has gone up by as much.
              assert.ok(
                Math.abs(rest.drawn - rest.y) <= 1,
                `drawn at ${rest.drawn}`,
              );
              // Live again and left untouched, twice: it is where it was each time.
              for (let round = 0; round < 2; round += 1) {
                frame = await reach("a");
                await long(frame);
                await frame.waitForFunction(
                  (y) => Math.max(scrollY, document.body.scrollTop) === y,
                  rest.y,
                );
                await leave();
                assert.equal((await still("a")).y, rest.y);
              }
            },
          ),
      ),
    );

  test(`${name}: a design scrolled sideways keeps its place (#33435)`, () =>
    scrolling(
      engine,
      {
        a: LONG.replace(
          "<body>",
          `<body><div style="width:900px;height:30px;display:flex">${"<button style='width:100px'>Go</button>".repeat(9)}</div><script>document.querySelectorAll("button").forEach((button, n) => { button.onclick = () => { window.pressed = n; }; });</script>`,
        ),
      },
      async ({ page, reach, leave, still, boxOf }) => {
        let frame = await reach("a");
        await page.mouse.wheel(120, 0);
        await frame.waitForFunction(() => scrollX >= 100);
        await leave();
        const { x } = await still("a");
        assert.ok(x > 0, `at rest at ${x}`);
        frame = await reach("a");
        await frame.waitForFunction((at) => scrollX === at, x);
        await leave();
        assert.equal((await still("a")).x, x);
        // Pressed at rest: what is drawn there is what is pressed.
        const box = await boxOf("a");
        await page.mouse.click(box.x + 150, box.y + 15);
        frame = await reach("a");
        await frame.waitForFunction(() => window.pressed !== undefined);
        assert.equal(
          await frame.evaluate(() => window.pressed),
          Math.floor((x + 150) / 100),
        );
      },
    ));

  const AREA = (rows, script) =>
    `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}#area{height:150px;overflow:auto}</style></head><body><div id="area">${rows}</div><p>Below</p><script>const area=document.getElementById("area");${script}</script></body></html>`;
  const ROWS = "<p>Row</p>".repeat(40);
  const areaAt = (frame, top) =>
    frame.waitForFunction(
      (at) => document.getElementById("area").scrollTop === at,
      top,
    );
  test(
    `${name}: a list drawn late keeps its place when its design is pressed to use it again (#33435)`,
    withListWheel(engine, () =>
      scrolling(
        engine,
        {
          a: AREA(
            "",
            `addEventListener("load",()=>setTimeout(()=>{area.innerHTML="${ROWS}";area.scrollTop=9999},600))`,
          ),
        },
        async ({ page, reach, leave, still, boxOf }) => {
          const drawn = (frame) =>
            frame.waitForFunction(
              () => document.querySelectorAll("p").length > 40,
            );
          let frame = await reach("a", 60);
          await drawn(frame);
          // It starts at its end: scrolled up from there.
          await page.mouse.wheel(0, -300);
          await frame.waitForFunction(() => {
            const { scrollTop, scrollHeight, clientHeight } =
              document.getElementById("area");
            return scrollTop < scrollHeight - clientHeight - 250;
          });
          await leave();
          const { inner } = await still("a");
          assert.ok(inner > 0, `at rest at ${inner}`);
          const box = await boxOf("a");
          await page.mouse.click(box.x + 40, box.y + 200);
          frame = await (
            await page.waitForSelector('[data-page-key="a"] iframe')
          ).contentFrame();
          await drawn(frame);
          await areaAt(frame, inner);
          await page.waitForFunction(
            (top) =>
              window.__said
                .filter((each) => each.type === "cp-plan-dom-snapshot")
                .at(-1)?.scroll.inner[0]?.top === top,
            inner,
          );
        },
      ),
    ),
  );

  test(`${name}: a design left scrolled, whose script scrolls it at a click on its still copy, stays where the script put it (#33435)`, () =>
    scrolling(
      engine,
      {
        a: LONG.replace(
          "</body>",
          '<script>addEventListener("click",()=>scrollTo(0,900))</script></body>',
        ),
        b: LONG,
      },
      async ({ page, reach, leave, still, at, boxOf }) => {
        const click = async (key) => {
          const box = await boxOf(key);
          await page.mouse.click(box.x + 60, box.y + 250);
        };
        const frame = await reach("a");
        await page.mouse.wheel(0, 400);
        await at(frame, 400);
        await click("b");
        await leave();
        assert.equal((await still("a")).y, 400);
        await click("a");
        await at(await reach("a"), 900);
        await click("b");
        await leave();
        assert.equal((await still("a")).y, 900);
      },
    ));

  for (const [when, held] of [
    ["whose script draws 0.7 s after it opens", false],
    ["that waits for a picture", true],
  ])
    test(`${name}: a design ${when} keeps its finished copy and its place when it is clicked and left before it has drawn (#33435)`, () =>
      scrolling(
        engine,
        {
          a: `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}</style></head><body>${held ? HELD : ""}<div id="m"><p>Loading</p></div><script>const draw=()=>{m.innerHTML=Array.from({length:60},(_,i)=>"<p>Drawn line "+(i+1)+"</p>").join("")};${held ? 'addEventListener("load",draw)' : "setTimeout(draw,700)"}</script></body></html>`,
          b: LONG,
          c: LONG,
        },
        async ({ page, reach, leave, still, at, boxOf, hold, answer }) => {
          const click = async (key) => {
            const box = await boxOf(key);
            await page.mouse.click(box.x + 60, box.y + 250);
          };
          const drawnLines = () =>
            page.evaluate(
              () =>
                document
                  .querySelector(
                    '[data-page-key="a"] [data-testid="plan-canvas-twin"]',
                  )
                  .shadowRoot.querySelectorAll("p").length,
            );
          const frame = await reach("a");
          await frame.waitForFunction(
            () => document.querySelectorAll("p").length === 60,
          );
          await page.mouse.wheel(0, 400);
          await at(frame, 400);
          await click("b");
          await leave();
          assert.equal((await still("a")).y, 400);
          assert.equal(await drawnLines(), 60);
          if (held) hold();
          const from = await page.evaluate(() => window.__said.length);
          await click("a");
          // It has said the page it has so far, the click made again there.
          if (held)
            await page.waitForFunction(
              (start) =>
                window.__said
                  .slice(start)
                  .some(
                    (each) =>
                      each.key === "a" &&
                      each.type === "cp-plan-dom-snapshot" &&
                      !each.settled,
                  ),
              from,
            );
          await click("b");
          await click("c");
          await leave();
          assert.equal((await still("a")).y, 400);
          assert.equal(await drawnLines(), 60);
          answer();
          await reach("c");
          await leave();
          assert.equal((await still("a")).y, 400);
          assert.equal(await drawnLines(), 60);
        },
      ));

  for (const how of ["rested on", "clicked"])
    test(`${name}: a design ${how}, scrolled and left before it has ever drawn is prepared after all, at the place it was left (#33435)`, () =>
      scrolling(
        engine,
        {
          a: `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}</style></head><body>${HELD}<div id="m">${"<p>Words</p>".repeat(40)}</div><script>addEventListener("load",()=>m.insertAdjacentHTML("beforeend","<p>Drawn late</p>"))</script></body></html>`,
          b: LONG,
        },
        async ({ page, reach, still, at, boxOf, answer }) => {
          if (how === "clicked") {
            const box = await boxOf("a");
            await page.mouse.click(box.x + 40, box.y + 200);
          }
          const frame = await reach("a");
          await page.mouse.wheel(0, 400);
          await at(frame, 400);
          const other = await boxOf("b");
          await page.mouse.click(other.x + 60, other.y + 250);
          await page.waitForSelector(
            '[data-page-key="b"][data-revealed="true"] iframe',
          );
          answer();
          await page.waitForFunction(() =>
            document
              .querySelector(
                '[data-page-key="a"] [data-testid="plan-canvas-twin"]',
              )
              ?.shadowRoot.textContent.includes("Drawn late"),
          );
          assert.equal((await still("a")).y, 400);
        },
        undefined,
        { held: true },
      ));

  test(
    `${name}: a list still loading whose scrollbar the person drags stays where they dragged it (#33435)`,
    withListWheel(engine, () =>
      scrolling(
        engine,
        {
          a: `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}#area{height:240px;overflow-y:scroll}#area::-webkit-scrollbar{width:14px}#area::-webkit-scrollbar-thumb{background:#888}</style></head><body>${HELD}<div id="area">${"<p>Row</p>".repeat(30)}</div><script>addEventListener("load",()=>area.insertAdjacentHTML("beforeend","<p>Row</p>".repeat(30)))</script></body></html>`,
          b: LONG,
        },
        async ({ page, reach, still, boxOf, hold, answer }) => {
          const area = (frame) =>
            frame.evaluate(() => document.getElementById("area").scrollTop);
          const drawn = (frame) =>
            frame.waitForFunction(
              () => document.querySelectorAll("p").length === 60,
            );
          let frame = await reach("a", 100);
          await drawn(frame);
          await page.mouse.wheel(0, 1_200);
          await frame.waitForFunction(
            () => document.getElementById("area").scrollTop >= 1_200,
          );
          const other = await boxOf("b");
          await page.mouse.click(other.x + 60, other.y + 250);
          assert.equal((await still("a")).inner, 1_200);
          // Half its rows are there: as far down as they go, its place owed.
          hold();
          frame = await reach("a", 100);
          assert.equal(await area(frame), 660);
          const box = await boxOf("a");
          const px = box.width / 300;
          await page.mouse.move(box.x + 293 * px, box.y + 210 * px);
          await page.mouse.down();
          await page.mouse.move(box.x + 293 * px, box.y + 110 * px, {
            steps: 5,
          });
          await page.mouse.up();
          // Once the whole drag has arrived: 100 px up a 240 px track, for 900 px
          // of rows, is 375 px from the 660 it was at.
          const left = 285;
          await frame.waitForFunction(
            (top) => document.getElementById("area").scrollTop === top,
            left,
          );
          assert.equal(
            await frame.evaluate(() => document.querySelectorAll("p").length),
            30,
          );
          answer();
          await drawn(frame);
          // Until it has said its settled DOM, which is when a place is given back.
          await page.waitForFunction((top) => {
            const said = window.__said
              .filter((each) => each.type === "cp-plan-dom-snapshot")
              .at(-1);
            return said?.settled && said.scroll.inner[0]?.top === top;
          }, left);
          assert.equal(await area(frame), left);
        },
        undefined,
        { ignoreDefaultArgs: ["--hide-scrollbars"] },
      ),
    ),
  );

  test(
    `${name}: a list that starts at its end stays at the top a person scrolled it to (#33435)`,
    withListWheel(engine, () =>
      scrolling(
        engine,
        { a: AREA(ROWS, 'addEventListener("load",()=>{area.scrollTop=9999})') },
        async ({ page, reach, leave, still }) => {
          let frame = await reach("a", 60);
          await frame.waitForFunction(
            () => document.getElementById("area").scrollTop > 500,
          );
          await page.mouse.wheel(0, -4_000);
          await areaAt(frame, 0);
          for (let round = 0; round < 2; round += 1) {
            await leave();
            assert.equal((await still("a")).inner, 0);
            await page.evaluate(() => {
              window.__said.length = 0;
            });
            frame = await reach("a", 60);
            await page.waitForFunction(() =>
              window.__said.some((each) => each.settled === true),
            );
            await areaAt(frame, 0);
          }
        },
      ),
    ),
  );

  test(`${name}: a design the pointer moves onto just as another zoom shows goes live; one a wheel brings under a still pointer rests until the pointer moves a pixel (#33435)`, () =>
    scrolling(
      engine,
      // Wider than the window at 100%, so that a wheel has room to pan.
      Object.fromEntries([..."abcde"].map((key) => [key, `<p>${key}</p>`])),
      async ({ page, boxOf }) => {
        const frames = () =>
          page.evaluate(() =>
            [...document.querySelectorAll("[data-page-key]")]
              .filter((each) => each.querySelector("iframe"))
              .map((each) => each.dataset.pageKey),
          );
        const goesLive = (key) =>
          page.waitForSelector(
            `[data-page-key="${key}"][data-revealed="true"] iframe`,
          );
        // Told as the new scale is on screen, before anything else runs.
        await page.evaluate(() => {
          const canvas = document.querySelector('[data-testid="plan-canvas"]');
          new MutationObserver((_, seen) => {
            seen.disconnect();
            const box = document
              .querySelector('[data-page-key="c"]')
              .getBoundingClientRect();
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
        });
        await goesLive("c");
        // Still, between two designs. The wheel brings the second under it.
        await page.evaluate(() =>
          window.__view.update((view) => ({ ...view, scale: 1 })),
        );
        await page.waitForSelector(
          '[data-testid="plan-canvas"][data-scale="1"]',
        );
        await page.clock.install();
        const { x, y } = await boxOf("b");
        await page.mouse.move(x - 20, y + 60);
        for (let n = 0; n < 5; n += 1) await page.mouse.wheel(20, 0);
        await page.waitForFunction(
          (left) =>
            document
              .querySelector('[data-page-key="b"]')
              .getBoundingClientRect().x < left,
          x - 90,
        );
        await page.clock.runFor(3_000);
        // (The one the pointer left is at rest too, if the wheel came late.)
        assert.ok(!(await frames()).includes("b"));
        await page.mouse.move(x - 19, y + 60);
        await goesLive("b");
      },
    ));

  test(
    `${name}: a list put back to its top stays there when another is scrolled after it (#33435)`,
    withListWheel(engine, () =>
      scrolling(
        engine,
        {
          a: AREA(ROWS, "area.scrollTop=9999").replace(
            "<p>Below</p>",
            `<div id="other" style="height:100px;overflow:auto">${ROWS}</div>`,
          ),
        },
        async ({ page, reach, leave, still, boxOf }) => {
          let frame = await reach("a", 60);
          await page.mouse.wheel(0, -4_000);
          await areaAt(frame, 0);
          const box = await boxOf("a");
          await page.mouse.move(box.x + 60, box.y + 200);
          await page.mouse.wheel(0, 90);
          await frame.waitForFunction(
            () => document.getElementById("other").scrollTop >= 90,
          );
          await leave();
          await still("a");
          frame = await reach("a", 60);
          await frame.waitForFunction(
            () => document.getElementById("other").scrollTop >= 90,
          );
          await areaAt(frame, 0);
        },
      ),
    ),
  );

  test(
    `${name}: a list drawn anew after it was scrolled is not put back where it was (#33435)`,
    withListWheel(engine, () =>
      scrolling(
        engine,
        {
          a: AREA(
            ROWS,
            'window.redraw=()=>{area.outerHTML=area.outerHTML.replaceAll("Row","New");document.body.style.height="600px"}',
          ),
        },
        async ({ page, reach, leave, still }) => {
          const forget = () =>
            page.evaluate(() => {
              window.__said.length = 0;
            });
          const settled = () =>
            page.waitForFunction(() =>
              window.__said.some((each) => each.settled === true),
            );
          let frame = await reach("a", 60);
          await settled();
          await page.mouse.wheel(0, 120);
          await frame.waitForFunction(
            () => document.getElementById("area").scrollTop >= 120,
          );
          await page.waitForFunction(() =>
            window.__said.some(({ type }) => type === "cp-plan-scrolled"),
          );
          // It makes the page taller too, which is always said.
          await forget();
          await frame.evaluate(() => window.redraw());
          // No scroll is heard from the new list: the page says it stands at its
          // top, whatever the canvas has kept by now.
          await page.waitForFunction(() => {
            const { place } =
              window.__said
                .filter((each) => each.type === "cp-plan-dom-snapshot")
                .at(-1) ?? {};
            return place && !(place.inner[0]?.top > 0);
          });
          await leave();
          assert.equal((await still("a")).inner, 0);
          await forget();
          frame = await reach("a", 60);
          await settled();
          await areaAt(frame, 0);
        },
      ),
    ),
  );

  test(`${name}: what is fixed in a design at rest draws nothing and takes no press outside its card, whatever the canvas does (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1000, height: 700 },
      });
      const ALL =
        "display:block!important;visibility:visible!important;opacity:1!important;position:fixed!important;inset:-1000px!important;margin:0!important;max-width:none!important;max-height:none!important;width:3000px!important;height:3000px!important;z-index:2147483647!important;pointer-events:auto!important;background:rgb(255,0,255)!important;clip-path:none!important";
      const html = `<!doctype html><html><head><style>.x,.x::before{content:"";${ALL}}</style></head><body><div class="x"></div><div style="${ALL}">x</div></body></html>`;
      const seen = () => settledTwin("h");
      // Pixels of its colour in its card and outside it, and what else than
      // its card a press outside it finds.
      const cardAt = () =>
        page.evaluate(() => {
          const { x, y } = document
            .querySelector(
              '[data-page-key="h"] [data-testid="plan-canvas-twin"]',
            )
            .getBoundingClientRect();
          return `${x},${y}`;
        });
      const look = async () => {
        // The canvas may still be moving: a picture it moved in is taken anew.
        let png, before;
        do {
          await page.evaluate(
            () =>
              new Promise((done) =>
                requestAnimationFrame(() => requestAnimationFrame(done)),
              ),
          );
          before = await cardAt();
          png = (await page.screenshot()).toString("base64");
        } while ((await cardAt()) !== before);
        return page.evaluate(async (b64) => {
          const twin = document.querySelector(
            '[data-page-key="h"] [data-testid="plan-canvas-twin"]',
          );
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
        }, png);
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
        await mount(page, config);
        await page.waitForSelector(seen());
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
        await page.evaluate(() =>
          window.__view.update(() => ({
            fit: false,
            scale: 0.6,
            x: 90,
            y: 70,
          })),
        );
        await check("zoomed out");
        if (touch) continue;
        await page.mouse.move(500, 60);
        await page.keyboard.down("Control");
        await page.mouse.wheel(0, -120);
        await check("in a zoom");
        await page.keyboard.up("Control");
        await page.mouse.wheel(30, 20);
        await check("in a pan");
        const handle = await page
          .locator('[data-page-key="h"] .cpc-label-handle')
          .first()
          .boundingBox();
        await page.mouse.move(
          handle.x + handle.width / 2,
          handle.y + handle.height / 2,
        );
        await page.mouse.down();
        await page.mouse.move(handle.x + 60, handle.y + 90, { steps: 4 });
        await page.waitForSelector('[data-page-key="h"][data-lifted]');
        await check("lifted");
        await page.mouse.up();
        // Its frame over it, as while it is edited.
        await page.evaluate((c) => window.__update(c), {
          ...config,
          pages: pages.map((each) => ({
            ...each,
            pinnedLive: each.key === "h",
          })),
        });
        await page.waitForSelector('[data-page-key="h"][data-revealed="true"]');
        await check("pinned");
      }
      assert.equal(
        await page.evaluate(() => document.querySelector(":modal")),
        null,
      );
    } finally {
      await browser.close();
    }
  });

  test(`${name}: what is fixed to a design's screen stands at rest where it does live, scrolled or not (#33435)`, () =>
    scrolling(
      engine,
      {
        a: `<!doctype html><html><head><style>body{margin:0;font:16px/30px sans-serif}p{margin:0}#sticky{position:sticky;top:0;height:20px}#top{position:fixed;top:20px;left:0;right:0;height:20px}#bar{position:fixed;bottom:0;left:0;right:0;height:24px}#add{position:fixed;right:10px;bottom:34px;width:20px;height:20px}#dialog{position:fixed;inset:0;margin:auto;width:100px;height:60px}#wide{width:900px}</style></head><body><div id="sticky"></div>${"<p>Line</p>".repeat(40)}<div id="wide">Wide</div><div id="top"></div><div id="bar"></div><div id="add"></div><div id="dialog"></div></body></html>`,
      },
      async ({ page, reach, leave, still }) => {
        const places = (root, from) =>
          ["sticky", "top", "bar", "add", "dialog"].map((id) => {
            const { x, y, width, height } = root
              .querySelector(`#${id}`)
              .getBoundingClientRect();
            return [id, x - from.x, y - from.y, width, height].map((value) =>
              typeof value === "number" ? Math.round(value) : value,
            );
          });
        const atRest = () =>
          page.evaluate((read) => {
            const twin = document.querySelector(
              '[data-page-key="a"] [data-testid="plan-canvas-twin"]',
            );
            return new Function(`return (${read})`)()(
              twin.shadowRoot,
              twin.getBoundingClientRect(),
            );
          }, String(places));
        const live = (frame) =>
          frame.evaluate(
            (read) =>
              new Function(`return (${read})`)()(document, { x: 0, y: 0 }),
            String(places),
          );
        const untouched = await atRest();
        let frame = await reach("a");
        assert.deepEqual(untouched, await live(frame));
        await page.mouse.wheel(150, 200);
        await frame.waitForFunction(() => scrollX >= 150 && scrollY >= 200);
        await leave();
        const { x, y } = await still("a");
        assert.ok(x >= 150 && y >= 200, `at rest at ${x}, ${y}`);
        const scrolled = await atRest();
        frame = await reach("a");
        await frame.waitForFunction(() => scrollX >= 150 && scrollY >= 200);
        assert.deepEqual(scrolled, await live(frame));
      },
    ));

  test(`${name}: a design at rest is laid out on its screen, as it is live (#33435)`, () =>
    scrolling(
      engine,
      {
        a: `<!doctype html><html><head><style>html,body{height:100%;margin:0}#app{height:100%}#app::after{content:"";display:block;height:900px}#foot{position:absolute;left:0;right:0;bottom:0;height:40px}@property --lead{syntax:"*";inherits:false}#rule{--lead:44px;line-height:var(--lead,20px)}#rule b{display:block;line-height:var(--lead,20px)}#wide{height:20px;@media (max-width:1000px){height:50px}}</style></head><body><div id="app"><div id="wide"></div><div id="rule"><b id="inner">Rule</b></div></div><div id="foot"></div></body></html>`,
      },
      async ({ page, reach }) => {
        const read = (root, from) =>
          ["app", "wide", "rule", "inner", "foot"].map((id) => {
            const element = root.querySelector(`#${id}`);
            const { x, y, width, height } = element.getBoundingClientRect();
            return [
              id,
              ...[x - from.x, y - from.y, width, height].map(Math.round),
            ];
          });
        const rest = await page.evaluate((source) => {
          const twin = document.querySelector(
            '[data-page-key="a"] [data-testid="plan-canvas-twin"]',
          );
          return new Function(`return (${source})`)()(
            twin.shadowRoot,
            twin.getBoundingClientRect(),
          );
        }, String(read));
        const frame = await reach("a");
        const live = await frame.evaluate(
          (source) =>
            new Function(`return (${source})`)()(document, { x: 0, y: 0 }),
          String(read),
        );
        assert.deepEqual(rest, live);
      },
    ));

  test(`${name}: a design as tall as its screen whose body hides what runs past its side is drawn at rest where it was scrolled to (#33435)`, () =>
    scrolling(
      engine,
      {
        a: `<!doctype html><html><head><style>html,body{height:100%;margin:0}body{overflow-x:hidden}div{contain:paint;overflow:hidden;text-align:right}p{height:90px;margin:0}p:nth-child(3n){background:#c00}p:nth-child(3n+1){background:#0a0}p:nth-child(3n+2){background:#00c}</style></head><body><div>${"<p>Row</p>".repeat(20)}</div></body></html>`,
      },
      async ({ page, reach, leave, still, boxOf }) => {
        // Its colours alone, clear of its words and of the card's edges.
        const seen = async () => {
          const box = await boxOf("a");
          const clip = {
            x: Math.round(box.x) + 60,
            y: Math.round(box.y) + 60,
            width: 100,
            height: 200,
          };
          return (await page.screenshot({ clip })).toString("base64");
        };
        const frame = await reach("a");
        await page.mouse.wheel(0, 700);
        await frame.waitForFunction(() => scrollY >= 700);
        const live = await seen();
        await leave();
        assert.ok((await still("a")).y >= 700);
        assert.ok((await seen()) === live, "drawn at rest as it was live");
      },
    ));

  test(`${name}: a design with no height of its own is at rest as tall as it is live, with what is placed from its bottom or loads late (#33435)`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 1400 },
      });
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
      await mount(page, {
        pool: 0,
        // All near enough to the view to be drawn, however tall they get.
        pages: Object.entries(designs).map(([key, html], index) => ({
          key,
          title: key,
          html,
          placement: { x: (index % 3) * 1280, y: index < 3 ? 0 : 1400 },
        })),
      });
      const route = await asked;
      const card = (key) =>
        page.evaluate((k) => {
          const twin = document.querySelector(
            `[data-page-key="${k}"] [data-testid="plan-canvas-twin"]`,
          );
          const from = twin.getBoundingClientRect();
          const at = twin.shadowRoot
            .querySelector("#mark")
            .getBoundingClientRect();
          return {
            width: from.width,
            height: Math.round(from.height),
            rest: [at.x - from.x, at.y - from.y, at.height].map(Math.round),
          };
        }, key);
      await route.fulfill(picture);
      await page.waitForFunction(() => {
        const twin = document.querySelector(
          '[data-page-key="late"] [data-testid="plan-canvas-twin"]',
        );
        const mark = twin?.shadowRoot.querySelector("#mark");
        return (
          mark?.offsetHeight > 500 && twin.offsetHeight >= mark.offsetHeight
        );
      });
      // The copies are drawn a few a frame.
      await page.waitForFunction(
        (count) =>
          document.querySelectorAll('[data-testid="plan-canvas-twin"]')
            .length === count,
        Object.keys(designs).length,
      );
      // In a frame as tall as the card, as the canvas gives it live.
      for (const key of ["below", "every", "fixed", "foot"]) {
        const { width, height, rest } = await card(key);
        const live = await page.evaluate(
          async ([html, width, cardHeight]) => {
            const frame = document.createElement("iframe");
            frame.style.cssText = `border:0;position:fixed;top:0;left:0;width:${width}px;height:${cardHeight}px`;
            frame.srcdoc = html;
            const loaded = new Promise((done) => (frame.onload = done));
            document.body.append(frame);
            await loaded;
            const { document: doc } = frame.contentWindow;
            const at = doc.querySelector("#mark").getBoundingClientRect();
            const page = doc.documentElement;
            const need = Math.max(
              page.offsetHeight,
              page.scrollHeight,
              doc.body.scrollHeight +
                2 * parseFloat(getComputedStyle(doc.body).marginTop),
            );
            frame.remove();
            return [need, at.x, at.y, at.height].map(Math.round);
          },
          [designs[key], width, height],
        );
        assert.deepEqual([height, ...rest], live, key);
      }
    } finally {
      await browser.close();
    }
  });

  test(`${name}: the design being edited keeps its frame and what was typed in it while others come and go (#33435)`, () =>
    scrolling(
      engine,
      {
        a: LONG.replace("<body>", '<body><input id="name">'),
        b: LONG,
        c: LONG,
      },
      async ({ page, reach, leave, still }) => {
        const frame = await reach("a");
        await frame.locator("#name").click();
        await page.keyboard.type("Ada");
        const own = await page.$('[data-page-key="a"] iframe');
        await frame.evaluate(() => {
          window.same = true;
        });
        const kept = async () => {
          assert.ok(await own.evaluate((element) => element.isConnected));
          assert.deepEqual(
            await frame.evaluate(() => [
              window.same,
              document.querySelector("#name").value,
            ]),
            [true, "Ada"],
          );
        };
        for (const [on, off] of [
          ["b", null],
          ["c", "b"],
          ["b", "c"],
        ]) {
          await reach(on);
          if (off) await still(off);
          await kept();
        }
        await leave();
        await kept();
      },
      "a",
    ));

  test(
    `${name}: a list that moves itself while nobody uses it keeps the person's place (#33435)`,
    withListWheel(engine, () =>
      scrolling(
        engine,
        {
          a: AREA(
            ROWS,
            'window.reply=()=>{area.insertAdjacentHTML("beforeend","<p>Reply</p>");area.scrollTop=9999}',
          ),
        },
        async ({ page, reach, leave, still }) => {
          let frame = await reach("a", 60);
          await page.mouse.wheel(0, 120);
          await frame.waitForFunction(
            () => document.getElementById("area").scrollTop >= 120,
          );
          await leave();
          const { inner } = await still("a");
          await page.evaluate(() => {
            window.__said.length = 0;
          });
          frame = await reach("a", 60);
          await page.waitForFunction(() =>
            window.__said.some((each) => each.settled === true),
          );
          await areaAt(frame, inner);
          // Its own doing, once settled, and the canvas hears where it stands.
          await frame.evaluate(() => window.reply());
          await page.waitForFunction(
            (top) =>
              window.__said
                .filter((each) => each.type === "cp-plan-dom-snapshot")
                .at(-1)?.scroll.inner[0]?.top > top,
            inner,
          );
          await leave();
          await still("a");
          frame = await reach("a", 60);
          await areaAt(frame, inner);
        },
      ),
    ),
  );

  test(`${name}: a design that scrolls itself after a wheel the canvas took is not kept there (#33435)`, () =>
    scrolling(
      engine,
      { a: LONG.replace("<style>", "<style>html{overflow:hidden}") },
      async ({ page, reach, still, count }) => {
        const frame = await reach("a");
        await page.waitForFunction(() =>
          window.__said.some((each) => each.settled === true),
        );
        await page.mouse.wheel(0, 40);
        await page.waitForFunction(() =>
          window.__said.some((each) => each.owner === "canvas"),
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
        // The canvas holds its designs while it pans: until it has stopped, a
        // move of the pointer leaves none.
        for (let n = 0; n < 200 && (await page.$("iframe")); n += 1) {
          await page.mouse.move(1278 + (n % 2), 799);
          await page.evaluate(() => new Promise(requestAnimationFrame));
        }
        assert.equal((await still("a")).y, 0);
        assert.equal(await count("cp-plan-scrolled"), 0);
      },
    ));
}
