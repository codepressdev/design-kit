/**
 * `design-kit canvas mcp [folder]`: an MCP server over stdio (Node built-ins
 * only) that lets an agent put pages on the person's canvas.
 *
 * - Tools: `canvas_add_page`, `canvas_update_page`, `canvas_list_pages`,
 *   `canvas_remove_page`, `canvas_show` and `canvas_share` (share-tool.mjs:
 *   the folder's canvas as a team link on CodePress), all in `CANVAS_TOOLS`, one
 *   list of `{ name, description, inputSchema, handler, annotations?, ui? }`.
 *   A tool is added by adding its object there.
 * - Each tool call makes sure a viewer is open on the folder: the one
 *   another session or the person already started (found through
 *   `registry.mjs`), else one started in this process on 127.0.0.1 at
 *   4747 or the next free port. Every answer gives its address.
 * - MCP Apps (`io.modelcontextprotocol/ui`): when the client says it shows
 *   `text/html;profile=mcp-app` resources, the tools marked `ui` link
 *   `ui://design-kit/canvas`, the canvas as `design-kit canvas build`
 *   writes it (the viewer and every page inlined, read-only), which the
 *   host shows in the conversation. Other clients get the address only.
 */
import { readFileSync } from "node:fs";

import { buildCanvasHtml } from "./build.mjs";
import { layoutPath } from "./discover.mjs";
import { CanvasModel } from "./model.mjs";
import { CanvasPages, PageError } from "./pages.mjs";
import { displayPath } from "./paths.mjs";
import { findOrClaimViewer, registryDir } from "./registry.mjs";
import { DEFAULT_PORT, startCanvasServer } from "./server.mjs";
import { canvasShareTool } from "./share-tool.mjs";

const VERSION = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
).version;

/** The MCP Apps extension's id, and the resource type it shows. */
export const UI_EXTENSION = "io.modelcontextprotocol/ui";
export const UI_MIME = "text/html;profile=mcp-app";
/** The canvas as an MCP App. */
export const CANVAS_UI_URI = "ui://design-kit/canvas";

/** Protocol versions this server speaks, newest first. */
export const PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
];

/** The MCP Apps view's height in the conversation, in pixels. */
export const APP_HEIGHT = 640;

/**
 * The handshake an MCP App does with its host (`ui/initialize`, then
 * `ui/notifications/initialized`, then its size), and its answers to the
 * host's teardown and ping. The viewer itself needs nothing from the host.
 */
export const APP_HANDSHAKE = `<script>
(() => {
  if (window.parent === window) return;
  const send = (message) =>
    window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
  send({
    id: 1,
    method: "ui/initialize",
    params: {
      protocolVersion: "2026-01-26",
      appInfo: { name: "design-kit canvas", version: ${JSON.stringify(VERSION)} },
      appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] },
    },
  });
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const data = event.data;
    if (!data || data.jsonrpc !== "2.0") return;
    if (data.id === 1 && ("result" in data || "error" in data)) {
      send({ method: "ui/notifications/initialized", params: {} });
      send({ method: "ui/notifications/size-changed", params: { height: ${APP_HEIGHT} } });
    } else if (data.id != null && (data.method === "ui/resource-teardown" || data.method === "ping")) {
      send({ id: data.id, result: {} });
    }
  });
})();
</script>`;

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Where to look: the address, as every answer ends; with a page's key,
 *  the link that opens the canvas at that page. */
const openLine = (url, key) =>
  `Open ${url}${key ? `/?node=${encodeURIComponent(key)}` : ""}`;

/** What an answer says when `canvas.json` could not take the entry. */
function heldNote(result) {
  if (result.saved !== false) return "";
  return result.heldFor === "unsupported"
    ? " canvas.json is of a newer design-kit, so its title, size and place were not saved."
    : " canvas.json could not be read, so its title, size and place were not saved.";
}

const viewportSchema = {
  type: "object",
  description:
    "The size the page was drawn for, in CSS pixels, such as { width: 1280, height: 800 } or { width: 390, height: 844 }.",
  properties: { width: { type: "number" }, height: { type: "number" } },
  required: ["width"],
};
const placementSchema = {
  type: "object",
  description:
    "Where the page's top-left corner goes on the canvas, in canvas pixels. Leave it out to let the canvas place it.",
  properties: { x: { type: "number" }, y: { type: "number" } },
  required: ["x", "y"],
};
const contentProperties = {
  html: {
    type: "string",
    description: "A whole HTML document; written as <title>.html.",
  },
  jsx: {
    type: "string",
    description:
      "A React module whose default export is the page (a Claude-style artifact), written as <title>.jsx. It may import react, lucide-react and recharts, and use Tailwind classes; any other import shows an Unsupported import card.",
  },
  path: {
    type: "string",
    description:
      "A file on this machine to put on the canvas (.html, .svg, an image, .md, .url, .jsx, .mmd), absolute or relative to the folder the agent runs in. A file already in the canvas folder stays where it is; any other is copied in.",
  },
  url: {
    type: "string",
    description:
      "An http(s) address to show as a page; written as a .url file.",
  },
};

/**
 * The canvas's tools. Each is `{ name, description, inputSchema,
 * handler(args, context), annotations?, ui? }`; `handler` resolves
 * `{ text, structuredContent? }` or throws (a `PageError`'s message is
 * the answer). `context.canvas` is the `CanvasSession`. `ui: true` links
 * the canvas's MCP App where the client shows one.
 */
export const CANVAS_TOOLS = [
  {
    name: "canvas_add_page",
    title: "Add a page to the canvas",
    description:
      "Put a mockup, screen or diagram on the person's canvas, a live board of pages they see in the browser. Give a title and exactly one of html (a whole HTML document), jsx (a React component), path (a file) or url. The page is written into the canvas folder and appears on the canvas within a moment; the answer gives the canvas's address to tell the person.",
    inputSchema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description:
            "The page's title on the canvas; its file is named after it.",
        },
        ...contentProperties,
        viewport: viewportSchema,
        placement: placementSchema,
      },
      required: ["title"],
    },
    ui: true,
    async handler(args, { canvas }) {
      const viewer = await canvas.viewer();
      const added = canvas.pages.add(args);
      const lines = [
        `Added "${added.title}" to the canvas as ${added.name} (key ${added.key}).${heldNote(added)}`,
      ];
      if (!added.shown)
        lines.push(
          `The canvas does not show ${added.key}: it lists no file under a hidden folder or node_modules. Write the page elsewhere in the folder to show it.`,
        );
      lines.push(
        viewer.note + openLine(viewer.url, added.shown ? added.key : undefined),
      );
      return {
        text: lines.join("\n"),
        structuredContent: {
          key: added.key,
          file: added.name,
          shown: added.shown,
          url: viewer.url,
        },
      };
    },
  },
  {
    name: "canvas_update_page",
    title: "Change a page on the canvas",
    description:
      "Change a page already on the canvas, by its key from canvas_list_pages: its content (html, jsx, path or url, of the page's own kind), title, viewport or placement (null clears one). The canvas shows the change within a moment.",
    inputSchema: {
      type: "object",
      properties: {
        key: {
          type: "string",
          description:
            "The page's key, from canvas_list_pages or canvas_add_page.",
        },
        title: { type: "string" },
        ...contentProperties,
        viewport: { ...viewportSchema, type: ["object", "null"] },
        placement: { ...placementSchema, type: ["object", "null"] },
      },
      required: ["key"],
    },
    async handler(args, { canvas }) {
      const viewer = await canvas.viewer();
      const updated = canvas.pages.update(args);
      return {
        text: `Updated ${updated.key}.${heldNote(updated)}\n${viewer.note}${openLine(viewer.url, updated.key)}`,
        structuredContent: { key: updated.key, url: viewer.url },
      };
    },
  },
  {
    name: "canvas_list_pages",
    title: "List the canvas's pages",
    description:
      "List the pages on the person's canvas, in canvas order, with each one's key, title, kind, viewport and placement, as the canvas shows them.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    async handler(_args, { canvas }) {
      const viewer = await canvas.viewer();
      const listed = canvas.pages.list();
      const lines = listed.pages.map((page) => {
        const size = page.viewport
          ? ` ${page.viewport.width}×${page.viewport.height ?? "auto"}`
          : "";
        return `- ${page.key}: "${page.title}" (${page.kind}${size})`;
      });
      if (listed.skipped.length)
        lines.push(
          `Skipped ${plural(listed.skipped.length, "file")}: ${listed.skipped
            .slice(0, 10)
            .map((each) => `${each.key} (${each.reason})`)
            .join(", ")}`,
        );
      return {
        text: [
          `"${listed.title}" has ${plural(listed.pages.length, "page")}.`,
          ...lines,
          viewer.note + openLine(viewer.url),
        ].join("\n"),
        structuredContent: { ...listed, url: viewer.url },
      };
    },
  },
  {
    name: "canvas_remove_page",
    title: "Remove a page from the canvas",
    description:
      "Remove a page from the canvas by its key: deletes its file from the canvas folder and its entry from canvas.json.",
    inputSchema: {
      type: "object",
      properties: {
        key: {
          type: "string",
          description: "The page's key, from canvas_list_pages.",
        },
      },
      required: ["key"],
    },
    annotations: { destructiveHint: true },
    async handler(args, { canvas }) {
      const viewer = await canvas.viewer();
      const removed = canvas.pages.remove(args);
      return {
        text: `Removed ${removed.key} and its file.${heldNote(removed)}\n${viewer.note}${openLine(viewer.url)}`,
        structuredContent: { key: removed.key, url: viewer.url },
      };
    },
  },
  {
    name: "canvas_show",
    title: "Show the canvas",
    description:
      "Show the person the canvas: inline in the conversation where the app can, and always its address.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    ui: true,
    async handler(_args, { canvas }) {
      const viewer = await canvas.viewer();
      const listed = canvas.pages.list();
      return {
        text: `The canvas of ${canvas.rootLabel} has ${plural(listed.pages.length, "page")}.\n${viewer.note}${openLine(viewer.url)}`,
        structuredContent: { pages: listed.pages.length, url: viewer.url },
      };
    },
  },
  canvasShareTool,
];

/**
 * One folder's canvas for one MCP session: its pages, and the viewer open
 * on it (another process's, or one this process starts).
 */
export class CanvasSession {
  /**
   * @param {{ root: object, cwd?: string, port?: number, viewerDir?: string,
   *   registry?: string, log?: (line: string) => void,
   *   startWaitMs?: number, findViewer?: typeof findOrClaimViewer }} options
   */
  constructor({
    root,
    cwd = process.cwd(),
    port = DEFAULT_PORT,
    viewerDir,
    registry = registryDir(),
    log = () => {},
    startWaitMs,
    findViewer = findOrClaimViewer,
  }) {
    this.findViewer = findViewer;
    this.root = root;
    this.cwd = cwd;
    this.port = port;
    this.viewerDir = viewerDir;
    this.registry = registry;
    this.log = log;
    this.startWaitMs = startWaitMs;
    this.layoutFile = layoutPath([root], cwd);
    this.rootLabel = displayPath(root.path, cwd);
    this.ownModel = new CanvasModel({
      roots: [root],
      layoutFile: this.layoutFile,
      cwd,
    });
    /** The viewer this process started, and its registry claim. */
    this.server = null;
    this.claim = null;
    this.pending = null;
    this.pages = new CanvasPages({
      root,
      model: this.ownModel,
      cwd,
      afterChange: () => this.server?.broadcast(),
    });
  }

  /**
   * The viewer open on the folder, started first when there is none:
   * `{ url, started, note }`, `note` being what the answer says about it.
   * Calls are taken one at a time.
   */
  viewer() {
    const run = async () => {
      if (this.server)
        return { url: this.server.url, started: false, note: "" };
      const found = await this.findViewer(this.root.real, {
        dir: this.registry,
        ...(this.startWaitMs === undefined
          ? {}
          : { startWaitMs: this.startWaitMs }),
      });
      if (found.url) {
        this.pages.model = this.ownModel;
        return { url: found.url, started: false, note: "" };
      }
      // `busy`: another process holds the folder but its viewer does not
      // answer; this session opens its own and records nothing.
      this.claim = found.claim ?? null;
      try {
        this.server = await startCanvasServer({
          roots: [this.root],
          urls: [],
          layoutFile: this.layoutFile,
          port: this.port,
          viewerDir: this.viewerDir,
          cwd: this.cwd,
          log: (line) => this.log(line),
        });
      } catch (error) {
        this.claim?.release();
        this.claim = null;
        throw error;
      }
      let recorded = false;
      try {
        recorded =
          this.claim?.ready(this.server.url, this.server.port) ?? false;
      } catch (error) {
        this.log(
          `could not record the canvas for other sessions: ${error?.message ?? error}`,
        );
      }
      // Not recorded: the claim is given up at once, so other sessions do
      // not wait on a folder that names no address.
      if (!recorded) {
        this.claim?.release();
        this.claim = null;
      }
      this.pages.model = this.server.model;
      this.log(`canvas of ${this.rootLabel} at ${this.server.url}`);
      return {
        url: this.server.url,
        started: true,
        note: `Started the canvas of ${this.rootLabel}; it stays open while this session runs. `,
      };
    };
    const next = (this.pending ?? Promise.resolve()).then(run, run);
    this.pending = next.catch(() => {});
    return next;
  }

  /** The canvas as one HTML document, for the MCP App. */
  async appHtml() {
    const { html } = await buildCanvasHtml({
      roots: [this.root],
      urls: [],
      layoutFile: this.layoutFile,
      viewerDir: this.viewerDir,
      cwd: this.cwd,
      headExtra: APP_HANDSHAKE,
      // The chat's sandbox opens no tab: the agent shares with canvas_share.
      share: false,
    });
    return html;
  }

  /** Stops the viewer this process started, and gives up its claim. */
  async close() {
    this.claim?.release();
    this.claim = null;
    const server = this.server;
    this.server = null;
    await server?.close();
  }
}

/** Whether an `initialize` request's client capabilities show MCP Apps. */
export function clientShowsApps(capabilities) {
  for (const where of [capabilities?.extensions, capabilities?.experimental]) {
    const mimeTypes = where?.[UI_EXTENSION]?.mimeTypes;
    if (Array.isArray(mimeTypes) && mimeTypes.includes(UI_MIME)) return true;
  }
  return false;
}

const rpcError = (id, code, message) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

/**
 * The server's protocol, without the transport: `handle(message)` resolves
 * the response to send, or null for a notification.
 */
export function createMcpHandler({ tools = CANVAS_TOOLS, session }) {
  const state = { apps: false };
  const context = { canvas: session };

  const toolList = () =>
    tools.map((tool) => ({
      name: tool.name,
      ...(tool.title ? { title: tool.title } : {}),
      description: tool.description,
      inputSchema: tool.inputSchema,
      ...(tool.annotations ? { annotations: tool.annotations } : {}),
      ...(state.apps && tool.ui
        ? {
            _meta: {
              ui: { resourceUri: CANVAS_UI_URI },
              "ui/resourceUri": CANVAS_UI_URI,
            },
          }
        : {}),
    }));

  const appResource = {
    uri: CANVAS_UI_URI,
    name: "canvas",
    title: "Canvas",
    description: "The canvas's pages, read-only.",
    mimeType: UI_MIME,
    _meta: { ui: { prefersBorder: true } },
  };

  const methods = {
    initialize(params) {
      state.apps = clientShowsApps(params?.capabilities);
      const asked = params?.protocolVersion;
      return {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked)
          ? asked
          : PROTOCOL_VERSIONS[0],
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false },
          extensions: { [UI_EXTENSION]: { mimeTypes: [UI_MIME] } },
        },
        serverInfo: {
          name: "design-kit-canvas",
          title: "design-kit canvas",
          version: VERSION,
        },
        instructions:
          "Put mockups, screens and diagrams on the person's canvas with canvas_add_page (HTML, JSX, a file or a URL); they appear on it within a moment. Tell the person the address each answer gives. canvas_share shares the canvas with their team on CodePress as a team-only link.",
      };
    },
    ping: () => ({}),
    "logging/setLevel": () => ({}),
    "tools/list": () => ({ tools: toolList() }),
    async "tools/call"(params) {
      const tool = tools.find((each) => each.name === params?.name);
      if (!tool)
        throw Object.assign(new Error(`unknown tool ${params?.name}`), {
          code: -32602,
        });
      try {
        const result = await tool.handler(params.arguments ?? {}, context);
        // Some clients (Claude Code) show the model only the structured
        // content when there is one, so it carries the answer's words too.
        return {
          content: [{ type: "text", text: result.text }],
          ...(result.structuredContent
            ? {
                structuredContent: {
                  message: result.text,
                  ...result.structuredContent,
                },
              }
            : {}),
        };
      } catch (error) {
        if (!(error instanceof PageError))
          session.log?.(`${tool.name}: ${error?.stack ?? error}`);
        return {
          content: [
            {
              type: "text",
              text:
                error instanceof PageError
                  ? `Not done: ${error.message}`
                  : `Not done: ${error?.message ?? error}`,
            },
          ],
          isError: true,
        };
      }
    },
    "resources/list": () => ({ resources: state.apps ? [appResource] : [] }),
    "resources/templates/list": () => ({ resourceTemplates: [] }),
    async "resources/read"(params) {
      if (params?.uri !== CANVAS_UI_URI)
        throw Object.assign(new Error(`no resource ${params?.uri}`), {
          code: -32002,
        });
      return {
        contents: [
          {
            uri: CANVAS_UI_URI,
            mimeType: UI_MIME,
            text: await session.appHtml(),
            _meta: appResource._meta,
          },
        ],
      };
    },
  };

  async function handleOne(message) {
    if (!message || typeof message !== "object" || message.jsonrpc !== "2.0")
      return rpcError(message?.id ?? null, -32600, "Invalid Request");
    const isRequest = message.id !== undefined && message.id !== null;
    if (typeof message.method !== "string") return null; // a response to nothing this server asked
    const method = methods[message.method];
    if (!isRequest) return null; // notifications need no answer
    if (!method)
      return rpcError(
        message.id,
        -32601,
        `Method not found: ${message.method}`,
      );
    try {
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: await method(message.params),
      };
    } catch (error) {
      return rpcError(
        message.id,
        Number.isInteger(error?.code) ? error.code : -32603,
        String(error?.message ?? error),
      );
    }
  }

  return {
    state,
    async handle(message) {
      if (Array.isArray(message)) {
        const answers = (await Promise.all(message.map(handleOne))).filter(
          Boolean,
        );
        return answers.length ? answers : null;
      }
      return handleOne(message);
    },
  };
}

/**
 * Serves `handler` over newline-delimited JSON-RPC on `input`/`output`
 * (MCP's stdio transport). Resolves when `input` ends.
 */
export function serveStdio({ handler, input, output }) {
  return new Promise((resolve) => {
    let buffer = "";
    const inflight = new Set();
    const write = (value) => {
      if (value) output.write(`${JSON.stringify(value)}\n`);
    };
    const take = (line) => {
      if (!line.trim()) return;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        write(rpcError(null, -32700, "Parse error"));
        return;
      }
      const work = handler
        .handle(message)
        .then(write, (error) =>
          write(
            rpcError(
              message?.id ?? null,
              -32603,
              String(error?.message ?? error),
            ),
          ),
        );
      inflight.add(work);
      work.finally(() => inflight.delete(work));
    };
    input.setEncoding?.("utf8");
    input.on("data", (chunk) => {
      buffer += chunk;
      let at;
      while ((at = buffer.indexOf("\n")) !== -1) {
        take(buffer.slice(0, at).replace(/\r$/, ""));
        buffer = buffer.slice(at + 1);
      }
    });
    input.on("end", () => {
      take(buffer);
      Promise.allSettled([...inflight]).then(() => resolve());
    });
  });
}
