#!/usr/bin/env node
/**
 * Re-shoots the README's images and clip from the demo sources beside this
 * file, into docs/media/. See docs/media/README.md for what each shows.
 *
 *   node docs/media/demo/capture.mjs [hero|demo|kit|agent|annotate|all]
 *
 * Run it from packages/design-kit after `pnpm run build:canvas`. It needs
 * Playwright's Chromium (`npx playwright install chromium`), ffmpeg (with
 * libx264), and cwebp and img2webp (libwebp). Nothing it runs touches the
 * demo sources: each shot works on a scratch copy under $TMPDIR.
 */
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const here = fileURLToPath(new URL(".", import.meta.url));
const media = join(here, "..");
const pkg = join(media, "..", "..");
const bin = join(pkg, "bin", "design-kit.mjs");
const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-media-"),
);

const run = (command, args, options = {}) =>
  execFileSync(command, args, { stdio: "inherit", ...options });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const kb = (file) => `${Math.round(statSync(file).size / 1024)} KB`;

/** Encodes a PNG still as WebP, `width` pixels wide. */
function still(png, name, width) {
  const out = join(media, `${name}.webp`);
  run("cwebp", [
    "-quiet",
    "-q",
    "88",
    "-m",
    "6",
    "-resize",
    `${width}`,
    "0",
    png,
    "-o",
    out,
  ]);
  console.log(`${name}.webp ${kb(out)}`);
}

/** A scratch copy of the demo canvas folder, as `<dir>/artifacts`. */
function artifactsCopy() {
  const dir = mkdtempSync(join(scratch, "canvas-"));
  cpSync(join(here, "artifacts"), join(dir, "artifacts"), { recursive: true });
  return dir;
}

/** Runs `design-kit <args>` in `cwd` until it prints its address. */
function serve(cwd, args) {
  const child = spawn(process.execPath, [bin, ...args], {
    cwd,
    stdio: ["pipe", "pipe", "inherit"],
  });
  return new Promise((resolve, reject) => {
    let text = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      text += chunk;
      const address = /http:\/\/127\.0\.0\.1:\d+/.exec(text)?.[0];
      if (address) resolve({ address, child });
    });
    child.on("exit", (code) =>
      reject(new Error(`design-kit ${args.join(" ")} exited ${code}`)),
    );
  });
}

/** Waits until every page frame on the canvas has drawn. */
async function settle(page, ms = 3500) {
  await page.waitForLoadState("load");
  await sleep(ms);
}

/**
 * A pointer drawn into the page, since a screenshot shows none: a dark arrow
 * that `move` glides and `click` pulses.
 */
async function addPointer(page) {
  await page.evaluate(() => {
    const el = document.createElement("div");
    el.id = "demo-pointer";
    el.innerHTML =
      '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M4 2l15 9.5-6.6 1.4 3.9 7.3-2.9 1.5-3.9-7.3L4 19z" fill="#0f1d2b" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    Object.assign(el.style, {
      position: "fixed",
      left: "0",
      top: "0",
      zIndex: "2147483647",
      pointerEvents: "none",
      filter: "drop-shadow(0 2px 3px rgba(0,0,0,.25))",
      transform: "translate(-4px,-2px)",
    });
    document.body.append(el);
  });
}

async function pointerAt(page, x, y) {
  await page.evaluate(
    ([x, y]) => {
      const el = document.getElementById("demo-pointer");
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
    },
    [x, y],
  );
}

/** A caption pill along the bottom of the view; null takes it away. */
async function caption(page, html) {
  await page.evaluate((html) => {
    let el = document.getElementById("demo-caption");
    if (!html) return el?.remove();
    if (!el) {
      el = document.createElement("div");
      el.id = "demo-caption";
      Object.assign(el.style, {
        position: "fixed",
        left: "50%",
        bottom: "28px",
        transform: "translateX(-50%)",
        zIndex: "2147483646",
        background: "#0f1d2b",
        color: "#fff",
        font: "500 15px/1.2 ui-sans-serif, system-ui, -apple-system, sans-serif",
        padding: "11px 18px",
        borderRadius: "999px",
        boxShadow: "0 8px 24px rgba(15,29,43,.25)",
        pointerEvents: "none",
        whiteSpace: "nowrap",
      });
      document.body.append(el);
    }
    el.innerHTML = html;
  }, html);
}

// ---------------------------------------------------------------- hero

async function hero(browser) {
  const dir = artifactsCopy();
  const { address, child } = await serve(dir, ["canvas", "artifacts"]);
  try {
    const page = await browser.newPage({
      viewport: { width: 1600, height: 1064 },
      deviceScaleFactor: 2,
    });
    await page.goto(address);
    await settle(page);
    await page.getByRole("button", { name: /^Fit/ }).click();
    await sleep(800);
    const png = join(scratch, "canvas-hero.png");
    await page.screenshot({ path: png });
    still(png, "canvas-hero", 1800);
    await page.close();
  } finally {
    child.kill();
  }
}

// ---------------------------------------------------------------- demo

/**
 * The clip, shot frame by frame: every step of a zoom or pan is one frame
 * at FPS, a pause is one frame held, and the live redraw is filmed in real
 * time. The frames become an MP4 and an animated WebP.
 */
const FPS = 15;

class Film {
  constructor(page, dir) {
    this.page = page;
    this.dir = dir;
    this.frames = [];
  }
  /** One frame, shown for `ms`. */
  async shot(ms = 1000 / FPS) {
    const file = join(
      this.dir,
      `f${String(this.frames.length).padStart(4, "0")}.png`,
    );
    await this.page.screenshot({ path: file });
    this.frames.push({ file, ms });
  }
  async hold(ms) {
    await this.shot(ms);
  }
  /** Films `ms` of real time, as fast as screenshots come. */
  async live(ms) {
    const end = Date.now() + ms;
    let last = Date.now();
    while (Date.now() < end) {
      const file = join(
        this.dir,
        `f${String(this.frames.length).padStart(4, "0")}.png`,
      );
      await this.page.screenshot({ path: file });
      const now = Date.now();
      this.frames.push({ file, ms: Math.max(now - last, 1000 / FPS) });
      last = now;
    }
  }
}

/** Glides the pointer from (x0, y0) to (x1, y1) over `steps` frames. */
async function glide(film, from, to, steps) {
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const ease = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    const x = from[0] + (to[0] - from[0]) * ease;
    const y = from[1] + (to[1] - from[1]) * ease;
    await film.page.mouse.move(x, y);
    await pointerAt(film.page, x, y);
    await film.shot();
  }
  return to;
}

/** Ctrl + wheel at the pointer, `steps` frames of `delta` each. */
async function zoom(film, at, delta, steps) {
  const { page } = film;
  await page.mouse.move(...at);
  await page.keyboard.down("Control");
  for (let i = 0; i < steps; i += 1) {
    await page.mouse.wheel(0, delta);
    await sleep(40);
    await film.shot();
  }
  await page.keyboard.up("Control");
}

/** A plain wheel (a two-finger scroll): pans. */
async function pan(film, dx, dy, steps) {
  for (let i = 0; i < steps; i += 1) {
    const t = (i + 0.5) / steps;
    const weight = Math.sin(Math.PI * t) * (Math.PI / 2);
    await film.page.mouse.wheel(dx * weight, dy * weight);
    await sleep(40);
    await film.shot();
  }
}

async function demo(browser) {
  const dir = artifactsCopy();
  const { address, child } = await serve(dir, ["canvas", "artifacts"]);
  const frames = mkdtempSync(join(scratch, "frames-"));
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
    });
    await page.goto(address);
    await settle(page);
    await page.getByRole("button", { name: /^Fit/ }).click();
    await sleep(600);
    await addPointer(page);
    const film = new Film(page, frames);
    let at = [640, 560];
    await pointerAt(page, ...at);
    await film.hold(1400);

    // Zoom in on the desktop mockup, then pan across to the phone.
    at = await glide(film, at, [330, 300], 10);
    await zoom(film, at, -10, 14);
    await film.hold(700);
    await pan(film, 70, 0, 16);
    await film.hold(500);
    await pan(film, 20, 35, 12);
    await film.hold(700);

    // Focus a page from the Pages menu.
    const pages = page.getByRole("button", { name: /^Pages/ });
    const box = await pages.boundingBox();
    at = await glide(
      film,
      at,
      [box.x + box.width / 2, box.y + box.height / 2],
      10,
    );
    await pages.click();
    await sleep(200);
    await film.hold(500);
    const item = page.getByRole("menuitemradio", { name: /Trip day · phone/ });
    const itemBox = await item.boundingBox();
    at = await glide(
      film,
      at,
      [itemBox.x + 40, itemBox.y + itemBox.height / 2],
      6,
    );
    await film.hold(250);
    await item.click();
    await sleep(500);
    at = await glide(film, at, [900, 520], 8);
    await film.hold(900);

    // Change the file on disk: the page redraws in place.
    await caption(page, "An agent saves <b>trip-day-phone.html</b> …");
    await film.hold(1100);
    const phone = join(dir, "artifacts", "trip-day-phone.html");
    writeFileSync(
      phone,
      readFileSync(join(here, "edit", "trip-day-phone.html")),
    );
    await caption(page, "… and the canvas redraws it live");
    await film.live(1800);
    await film.hold(1600);
    await caption(page, null);

    // Back out to every page.
    const fit = page.getByRole("button", { name: /^Fit/ });
    const fitBox = await fit.boundingBox();
    at = await glide(
      film,
      at,
      [fitBox.x + fitBox.width / 2, fitBox.y + fitBox.height / 2],
      10,
    );
    await fit.click();
    await sleep(500);
    await film.hold(1800);
    await page.close();

    encodeClip(film.frames);
  } finally {
    child.kill();
  }
}

function encodeClip(frames) {
  const list = join(scratch, "frames.txt");
  writeFileSync(
    list,
    frames
      .map(
        ({ file, ms }) => `file '${file}'\nduration ${(ms / 1000).toFixed(3)}`,
      )
      .join("\n") + `\nfile '${frames.at(-1).file}'\n`,
  );
  const mp4 = join(media, "canvas-demo.mp4");
  run("ffmpeg", [
    ...["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list],
    ...["-vf", "scale=1600:-2:flags=lanczos,fps=30", "-c:v", "libx264"],
    ...["-preset", "slow", "-crf", "20", "-pix_fmt", "yuv420p"],
    ...["-movflags", "+faststart", mp4],
  ]);
  console.log(`canvas-demo.mp4 ${kb(mp4)}`);

  // The animated WebP: each frame scaled down, then img2webp with its own
  // duration, so a held frame costs one frame.
  const small = mkdtempSync(join(scratch, "small-"));
  run("ffmpeg", [
    ...[
      "-y",
      "-loglevel",
      "error",
      "-i",
      join(frames[0].file, "..", "f%04d.png"),
    ],
    ...["-vf", "scale=1400:-2:flags=lanczos", join(small, "f%04d.png")],
  ]);
  const webp = join(media, "canvas-demo.webp");
  const args = [
    ...["-loop", "0", "-lossy", "-q", "75", "-m", "6"],
    // Key frames often enough that lossy frames never pile up into smears.
    ...["-kmin", "3", "-kmax", "6"],
  ];
  frames.forEach(({ ms }, index) =>
    args.push(
      "-d",
      `${Math.round(ms)}`,
      join(small, `f${String(index + 1).padStart(4, "0")}.png`),
    ),
  );
  run("img2webp", [...args, "-o", webp]);
  console.log(`canvas-demo.webp ${kb(webp)}`);
}

// ---------------------------------------------------------------- boards

/** The README's side-by-side images: panels on one white board. */
const BOARD_CSS = `
  * { box-sizing: border-box; }
  body { margin: 0; background: #fff; color: #0f1d2b;
    font: 15px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  .board { display: flex; align-items: center; gap: 22px; padding: 26px 30px; width: max-content; }
  .panel { display: flex; flex-direction: column; gap: 12px; }
  .label { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; font-weight: 600; font-size: 16px; }
  .label code { font: 500 13px ui-monospace, SFMono-Regular, Menlo, monospace; color: #5b6b7c; }
  .shot { border: 1px solid #e4e9ef; border-radius: 12px; overflow: hidden;
    box-shadow: 0 10px 30px rgba(15, 29, 43, .08); display: block; }
  .arrow { display: flex; flex-direction: column; align-items: center; gap: 8px;
    color: #5b6b7c; font: 500 13px ui-monospace, SFMono-Regular, Menlo, monospace; }
  .arrow svg { width: 44px; height: 44px; }
`;
const ARROW =
  '<svg viewBox="0 0 24 24" fill="none" stroke="#0e7c86" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h15M13 6l6 6-6 6"/></svg>';
const dataUri = (png) =>
  `data:image/png;base64,${readFileSync(png).toString("base64")}`;

/** Lays `body` out on a board and saves it as `<name>.webp`. */
async function board(browser, name, body) {
  const page = await browser.newPage({
    viewport: { width: 800, height: 600 },
    deviceScaleFactor: 2,
  });
  await page.setContent(
    `<!doctype html><meta charset="utf-8"><style>${BOARD_CSS}</style><div class="board">${body}</div>`,
  );
  await sleep(300);
  const png = join(scratch, `${name}.png`);
  await page.locator(".board").screenshot({ path: png });
  const width = await page.locator(".board").evaluate((el) => el.offsetWidth);
  still(png, name, Math.min(1800, width * 2));
  await page.close();
}

/** A page screenshot at `width` × `height`, two device pixels a pixel. */
async function pageShot(browser, url, file, width, height) {
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: 2,
  });
  await page.goto(url);
  await sleep(1200);
  await page.screenshot({ path: file });
  await page.close();
  return file;
}

// ---------------------------------------------------------------- kit

/**
 * A kit captured from the demo Storybook (build it first with
 * demo/storybook/build.sh), then the App Shell story as captured beside the
 * mockup `kit.mjs compose` makes of it with demo/kit/main.html: real
 * components, and the hand-drawn part (`data-kit-new`) dashed.
 */
async function kit(browser) {
  const dir = mkdtempSync(join(scratch, "kit-"));
  cpSync(join(here, "storybook"), dir, {
    recursive: true,
    filter: (path) => !/[/\\](node_modules|design-kit)$/.test(path),
  });
  run(process.execPath, [bin, "capture", "stories"], { cwd: dir });
  const tool = join(dir, "design-kit", "kit.mjs");
  const frame = "story:layout-app-shell--trip@1280";
  const plain = join(dir, "plain.html");
  const composed = join(dir, "composed.html");
  run(process.execPath, [tool, "compose", "--frame", frame, "--out", plain]);
  run(process.execPath, [
    ...[tool, "compose", "--frame", frame],
    ...["--slot", `main=${join(here, "kit", "main.html")}`, "--show-new"],
    ...["--out", composed],
  ]);
  const before = await pageShot(
    browser,
    `file://${plain}`,
    join(dir, "before.png"),
    1280,
    540,
  );
  const after = await pageShot(
    browser,
    `file://${composed}`,
    join(dir, "after.png"),
    1280,
    540,
  );
  await board(
    browser,
    "kit-compose",
    `<div class="panel" style="width: 300px"><div class="label">Captured from Storybook <code>${frame}</code></div>
       <img class="shot" src="${dataUri(before)}" width="300"></div>
     <div class="arrow">${ARROW}<span>kit.mjs compose</span></div>
     <div class="panel"><div class="label">Composed mockup <code>real components · new part dashed</code></div>
       <img class="shot" src="${dataUri(after)}" width="1180"></div>`,
  );
}

// ---------------------------------------------------------------- agent

/** Speaks MCP (newline-delimited JSON-RPC) to a child's stdin and stdout. */
function mcpClient(child) {
  const waiting = new Map();
  let buffer = "";
  let id = 0;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf("\n")) !== -1) {
      const message = JSON.parse(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      waiting.get(message.id)?.(message);
    }
  });
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  return {
    notify: (method) => send({ jsonrpc: "2.0", method }),
    call(method, params) {
      id += 1;
      const mine = id;
      send({ jsonrpc: "2.0", id: mine, method, params });
      return new Promise((resolve) => waiting.set(mine, resolve));
    },
  };
}

const escapeHtml = (text) =>
  text.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

/**
 * `design-kit canvas mcp artifacts` on a copy of the demo folder, called as
 * an agent calls it: `canvas_add_page` with demo/agent/invite-phone.html.
 * The image is the call and the server's answer as sent, beside the canvas
 * at the address that answer gives.
 */
async function agent(browser) {
  const dir = artifactsCopy();
  const child = spawn(process.execPath, [bin, "canvas", "mcp", "artifacts"], {
    cwd: dir,
    env: { ...process.env, DESIGN_KIT_CANVAS_STATE: join(dir, "registry") },
    stdio: ["pipe", "pipe", "inherit"],
  });
  try {
    const mcp = mcpClient(child);
    await mcp.call("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "readme-capture", version: "1" },
    });
    mcp.notify("notifications/initialized");
    const html = readFileSync(join(here, "agent", "invite-phone.html"), "utf8");
    const args = {
      title: "Invite · phone",
      html,
      viewport: { width: 390, height: 844 },
      placement: { x: 3000, y: 0 },
    };
    const added = await mcp.call("tools/call", {
      name: "canvas_add_page",
      arguments: args,
    });
    const said = added.result?.content?.[0]?.text ?? "";
    const address = /Open (http:\/\/127\.0\.0\.1:\d+\S*)/.exec(said)?.[1];
    if (!address)
      throw new Error(`no address in the answer: ${JSON.stringify(added)}`);

    const page = await browser.newPage({
      viewport: { width: 700, height: 1000 },
      deviceScaleFactor: 2,
    });
    await page.goto(address);
    await settle(page);
    const canvas = join(dir, "canvas.png");
    await page.screenshot({ path: canvas });
    await page.close();

    const shown = JSON.stringify(
      {
        ...args,
        html: `<!doctype html>… (${(html.length / 1024).toFixed(1)} KB)`,
      },
      null,
      2,
    );
    await board(
      browser,
      "canvas-agent",
      `<div class="panel" style="width: 440px">
         <div class="label">An MCP client calls <code>design-kit canvas mcp</code></div>
         <div class="term">
           <div class="who">→ tools/call <b>canvas_add_page</b></div>
           <pre>${escapeHtml(shown)}</pre>
           <div class="who">← result</div>
           <pre class="ok">${escapeHtml(said)}</pre>
         </div>
       </div>
       <div class="panel"><div class="label">The canvas, at the address it answered</div>
         <img class="shot" src="${dataUri(canvas)}" width="700"></div>
       <style>
         .board { align-items: flex-start; }
         .term { background: #0f1d2b; color: #d7e0ea; border-radius: 12px; padding: 18px 20px;
           font: 13px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace; }
         .term pre { margin: 6px 0 16px; white-space: pre-wrap; word-break: break-word; font: inherit; }
         .term .who { color: #7fd1d6; }
         .term .ok { color: #bfe8c9; margin-bottom: 0; }
       </style>`,
    );
  } finally {
    child.stdin.end();
    child.kill();
  }
}

// ---------------------------------------------------------------- annotate

/**
 * `design-kit annotate` in front of a server for the demo desktop mockup,
 * with a pin on "Book the stay" and a region box round the budget card,
 * each with its note. Nothing is sent.
 */
async function annotate(browser) {
  const html = readFileSync(join(here, "artifacts", "trip-overview.html"));
  const app = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(html);
  });
  await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
  const target = `http://127.0.0.1:${app.address().port}/`;
  const root = mkdtempSync(join(scratch, "annotate-"));
  const { address, child } = await serve(root, [
    ...["annotate", target, "--no-open", "--root", root],
  ]);
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
    });
    await page.goto(address);
    await page.waitForFunction(() => globalThis.__designKitAnnotatorInstance);
    await sleep(800);
    const control = async (name) => {
      const rect = await page.evaluate(
        (name) => globalThis.__designKitAnnotatorInstance.getControlRect(name),
        name,
      );
      await page.mouse.click(rect.centerX, rect.centerY);
      await sleep(250);
    };
    await control("mode-annotate");
    const book = await page
      .getByRole("button", { name: "Book the stay" })
      .boundingBox();
    await page.mouse.click(book.x + book.width - 2, book.y + 1);
    await sleep(300);
    await page.keyboard.type("Make this the only primary button in the header");
    await control("note-save");
    await control("tool-box");
    const budget = await page.locator("section.card").nth(2).boundingBox();
    await page.mouse.move(budget.x - 6, budget.y - 6);
    await page.mouse.down();
    await page.mouse.move(
      budget.x + budget.width + 6,
      budget.y + budget.height + 6,
      {
        steps: 8,
      },
    );
    await page.mouse.up();
    await sleep(300);
    await page.keyboard.type(
      "Budget total is hard to find: make it the card's headline",
    );
    await control("note-save");
    await page.mouse.move(600, 790);
    await sleep(400);
    const png = join(scratch, "send-to-fix.png");
    await page.screenshot({ path: png });
    still(png, "send-to-fix", 1600);
    await page.close();
  } finally {
    child.kill();
    app.close();
  }
}

// ---------------------------------------------------------------- main

const which = process.argv[2] ?? "all";
const shots = { hero, demo, kit, agent, annotate };
const browser = await chromium.launch();
try {
  for (const [name, shoot] of Object.entries(shots))
    if (which === "all" || which === name) await shoot(browser);
} finally {
  await browser.close();
  rmSync(scratch, { recursive: true, force: true });
}
