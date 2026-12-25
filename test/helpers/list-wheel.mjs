/**
 * #34641: in WebKit on Linux, a frame that loads while it takes no pointer
 * (`pointer-events: none`, or hidden) and is given it later never scrolls the
 * lists in it by wheel: the event arrives, and `scrollTop` stays. The canvas's
 * frames load that way, on main too, so a test that turns the wheel over a
 * list inside a design cannot pass there.
 *
 * Asked of the browser itself, once per engine, and not told by the platform's
 * name: such a test runs again as soon as the browser is mended.
 */
const LIST = `<body style="margin:0"><div id="list" style="height:150px;overflow:auto"><div style="height:1200px">x</div></div><script>addEventListener("wheel",()=>{window.turned=true},{passive:true})</script>`;

async function probe(engine) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 800, height: 400 },
    });
    await page.setContent(
      `<style>body{margin:0}iframe{width:300px;height:300px;border:0;float:left}</style><iframe id="late" style="pointer-events:none" srcdoc='${LIST}'></iframe><iframe id="plain" srcdoc='${LIST}'></iframe>`,
    );
    const [late, plain] = await Promise.all(
      ["late", "plain"].map(async (id) => {
        const frame = await (await page.$(`#${id}`)).contentFrame();
        await frame.waitForSelector("#list");
        return frame;
      }),
    );
    const drawn = () =>
      page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
      );
    await drawn();
    await page.$eval("#late", (frame) => {
      frame.style.pointerEvents = "auto";
    });
    await drawn();
    const top = (frame) =>
      frame.evaluate(() => document.getElementById("list").scrollTop);
    // Turned more than once: a browser can miss the first turn, which comes as
    // the frame gets its pointer, and with it those that follow at once (one
    // run of turns goes to one place), so each has 80 frames to itself.
    await page.mouse.move(30, 30);
    for (let turn = 0; turn < 3; turn += 1) {
      await page.mouse.wheel(0, 40);
      for (let n = 0; n < 40; n += 1) {
        if ((await top(late)) > 0) return false;
        await drawn();
      }
    }
    // The wheel was heard there, and works over a frame that always took the
    // pointer.
    await late.waitForFunction(() => window.turned === true);
    await page.mouse.move(330, 30);
    await page.mouse.wheel(0, 40);
    await plain.waitForFunction(
      () => document.getElementById("list").scrollTop > 0,
    );
    return (await top(late)) === 0
      ? "this browser does not scroll a list by wheel in a frame that got its pointer after it loaded (#34641)"
      : false;
  } finally {
    await browser.close();
  }
}

const asked = new Map();

/** Why a wheel over a list in a design does nothing in this browser, or false
 *  where it scrolls. Only WebKit is asked: in another browser such a list is
 *  news, and its test is to fail. */
export async function listWheelFault(engine) {
  const name = engine.name();
  if (name !== "webkit") return false;
  if (!asked.has(name)) asked.set(name, probe(engine));
  return asked.get(name);
}

/** A test that turns the wheel over a list in a design: skipped, and says why,
 *  in a browser where that does nothing. */
export const withListWheel = (engine, run) => async (t) => {
  const fault = await listWheelFault(engine);
  if (fault) return t.skip(fault);
  await run();
};
