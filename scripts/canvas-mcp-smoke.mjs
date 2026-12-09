#!/usr/bin/env node
/**
 * `design-kit canvas mcp` as an agent runs it, on any OS (the Windows CI
 * job runs it): starts `bin/design-kit.mjs canvas mcp artifacts` in a
 * scratch folder, speaks MCP over its stdin and stdout, checks the tool
 * list (the five canvas tools and `canvas_share`), adds a page (which opens
 * the canvas on 127.0.0.1), reads the canvas's state at the address the
 * answer gave and the MCP App resource (`ui://design-kit/canvas`), checks
 * that a device name (`nul.html`) is refused and nothing is written outside
 * the folder, then ends stdin and expects the process to exit 0 and give its
 * viewer up.
 *
 * `DESIGN_KIT_BIN` runs another copy's bin, such as an installed package's
 * (scripts/canvas-cli-smoke.mjs does).
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const bin =
  process.env.DESIGN_KIT_BIN ||
  fileURLToPath(new URL("../bin/design-kit.mjs", import.meta.url));
const TOOLS = [
  "canvas_add_page",
  "canvas_list_pages",
  "canvas_remove_page",
  "canvas_share",
  "canvas_show",
  "canvas_update_page",
];
const scratch = mkdtempSync(
  join(process.env.TMPDIR || tmpdir(), "design-kit-mcp-smoke-"),
);
const cwd = join(scratch, "project");
const registry = join(scratch, "registry");
mkdirSync(cwd);

function fail(message) {
  console.error(`canvas mcp smoke: ${message}`);
  process.exitCode = 1;
}

const child = spawn(
  process.execPath,
  [bin, "canvas", "mcp", "artifacts", "--port", "0"],
  {
    cwd,
    env: { ...process.env, DESIGN_KIT_CANVAS_STATE: registry },
    stdio: ["pipe", "pipe", "inherit"],
  },
);
const timer = setTimeout(() => {
  fail("timed out");
  child.kill();
}, 60_000);

const answers = new Map();
const waiting = new Map();
let buffer = "";
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf("\n")) !== -1) {
    const message = JSON.parse(buffer.slice(0, at));
    buffer = buffer.slice(at + 1);
    answers.set(message.id, message);
    waiting.get(message.id)?.(message);
  }
});
let id = 0;
function call(method, params) {
  id += 1;
  const mine = id;
  child.stdin.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: mine, method, params })}\n`,
  );
  return answers.has(mine)
    ? Promise.resolve(answers.get(mine))
    : new Promise((resolve) => waiting.set(mine, resolve));
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    get(url, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () =>
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))),
      );
    }).on("error", reject);
  });
}

try {
  const init = await call("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "smoke", version: "1" },
  });
  if (!init.result?.serverInfo) fail(`initialize: ${JSON.stringify(init)}`);
  child.stdin.write(
    `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
  );
  const listed = await call("tools/list", {});
  const names = (listed.result?.tools ?? []).map((tool) => tool.name).sort();
  if (JSON.stringify(names) !== JSON.stringify(TOOLS))
    fail(`tools/list: ${JSON.stringify(names)}`);
  const added = await call("tools/call", {
    name: "canvas_add_page",
    arguments: {
      title: "../../Smoke page",
      html: "<!doctype html><title>Smoke page</title><h1>Hello</h1>",
      viewport: { width: 390, height: 844 },
    },
  });
  const said = added.result?.content?.[0]?.text ?? "";
  console.log(said);
  const address = /Open (http:\/\/127\.0\.0\.1:\d+)/.exec(said)?.[1];
  if (!address) fail(`no address in: ${said}`);
  else {
    const state = await getJson(`${address}/_canvas/state`);
    const page = state.pages.find((each) => each.key === "smoke-page.html");
    if (!page)
      fail(`the canvas has no smoke-page.html: ${JSON.stringify(state.pages)}`);
    else if (page.viewport?.width !== 390)
      fail(`viewport ${JSON.stringify(page.viewport)}`);
  }
  const app = await call("resources/read", { uri: "ui://design-kit/canvas" });
  if (!app.result?.contents?.[0]?.text?.includes("Hello"))
    fail(
      `the MCP App resource lacks the page: ${JSON.stringify(app).slice(0, 300)}`,
    );
  const refused = await call("tools/call", {
    name: "canvas_add_page",
    arguments: { title: "nul.html", html: "<p>x</p>" },
  });
  if (!refused.result?.isError)
    fail(`nul.html was not refused: ${JSON.stringify(refused)}`);
  const files = readdirSync(cwd, { recursive: true }).map(String).sort();
  const expected = [
    "artifacts",
    join("artifacts", "canvas.json"),
    join("artifacts", "smoke-page.html"),
  ];
  if (JSON.stringify(files) !== JSON.stringify(expected.sort()))
    fail(`files: ${JSON.stringify(files)}`);
  child.stdin.end();
  const code = await new Promise((resolve) => child.on("exit", resolve));
  if (code !== 0) fail(`exit code ${code}`);
  const left = existsSync(registry) ? readdirSync(registry) : [];
  if (left.length) fail(`registry left behind: ${left.join(", ")}`);
} finally {
  clearTimeout(timer);
  if (child.exitCode === null) child.kill();
  rmSync(scratch, { recursive: true, force: true });
}
if (!process.exitCode) console.log("canvas mcp smoke: ok");
