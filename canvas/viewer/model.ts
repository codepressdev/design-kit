/**
 * What the local canvas viewer is given: by the server (`/_canvas/events`)
 * when live, or inlined in the file by `design-kit canvas build`.
 */
import type { PageViewport } from "../src/canvasModel.ts";

export type PageKind =
  | "html"
  | "svg"
  | "image"
  | "markdown"
  | "jsx"
  | "mermaid"
  | "link";

/** Whether a URL page's site lets the canvas frame it: `checking` until the
 *  CLI has asked it, `unknown` when it could not be reached. */
export type FrameStatus = "checking" | "allowed" | "refused" | "unknown";

export interface ViewerPage {
  /** Its path relative to the root, with `/`; a URL given on the command
   *  line is its own key. */
  key: string;
  kind: PageKind;
  title: string;
  viewport: PageViewport | null;
  placement: { x: number; y: number } | null;
  updatedAt: string | null;
  /** Goes up each time the file changes. */
  version: number;
  url?: string;
  /** A URL page: whether it is framed, and why not. */
  frame?: FrameStatus;
  frameReason?: string;
}

export interface ViewerState {
  title: string;
  /** The folders, files and URLs shown, as the person named them. */
  roots: string[];
  layoutFile: string;
  pages: ViewerPage[];
  skipped: { key: string; reason: string }[];
  warnings: string[];
}

/** Sharing's progress, as the server sends it (`ShareFlow` in
 *  src/canvas/share.mjs). It never carries a token. */
export type SharePrevious = { link: string; orgName: string };

export type ShareStatus =
  | {
      phase: "idle";
      note?: string;
      /** The last good link, still on view after a share that stopped. */
      previous?: SharePrevious;
      signedIn?: boolean;
    }
  | { phase: "signin"; signInUrl: string; pages: number; signedIn?: boolean }
  | { phase: "uploading"; pages: number; signedIn?: boolean }
  | {
      phase: "done";
      link: string;
      org: string;
      orgName: string;
      orgCount: number;
      pages: number;
      saved?: boolean;
      signedIn?: boolean;
      invite?: {
        phase: "signin" | "sending" | "sent" | "error";
        message: string;
        signInUrl?: string;
      };
    }
  | {
      phase: "error";
      code: string;
      message: string;
      /** Where in CodePress the person fixes it (a link turned off). */
      actionUrl?: string;
      /** The last good link, still on view beside what stopped this share. */
      previous?: SharePrevious;
      signedIn?: boolean;
    };

export interface ViewerConfig {
  mode: "live" | "static";
  /** Sent with every write; only the viewer's own page has it. */
  writeToken?: string;
  shareUrl: string;
  /** Whether files and links can be added (a folder is being watched). */
  canAdd: boolean;
  /**
   * `false` where Share can do nothing: the canvas inside an agent's chat
   * (an MCP App), whose sandbox opens no tab. The agent shares it there,
   * with canvas_share.
   */
  canShare?: boolean;
  /** An export's canvas, and each page's document by key. */
  state?: ViewerState;
  docs?: Record<string, string>;
  /** An export's page runtimes (JSX, Mermaid), each once, by name. */
  runtimes?: Record<string, string>;
  exportedAt?: string;
  /** A kit canvas (#30659): where its `canvas-index.json` is, relative to
   *  this page (`design-kit canvas --kit`, or a static kit site). */
  kit?: { index: string };
  /** #31100: this server opens iOS screens live in Terminal's simulators
   *  (`/_canvas/ios-live/*`). Absent on a static site and a share. */
  iosLive?: boolean;
}

export const EMPTY_STATE: ViewerState = {
  title: "canvas",
  roots: [],
  layoutFile: "canvas.json",
  pages: [],
  skipped: [],
  warnings: [],
};

export function readConfig(): ViewerConfig {
  const node = document.getElementById("cpc-viewer-config");
  const parsed = node?.textContent
    ? (JSON.parse(node.textContent) as ViewerConfig)
    : null;
  return (
    parsed ?? {
      mode: "static",
      shareUrl: "https://codepress.dev",
      canAdd: false,
    }
  );
}

/** The kinds' names, as the bar's chips and the info popover say them. */
export const KIND_LABEL: Record<PageKind, string> = {
  html: "HTML",
  svg: "SVG",
  image: "Image",
  markdown: "Markdown",
  jsx: "React",
  mermaid: "Mermaid",
  link: "URL",
};

/** The bar's chips: each kind of page on the canvas, with how many. */
export function sourceChips(
  pages: readonly ViewerPage[],
): { kind: PageKind; label: string; count: number }[] {
  const order: PageKind[] = [
    "jsx",
    "html",
    "mermaid",
    "svg",
    "image",
    "markdown",
    "link",
  ];
  return order
    .map((kind) => ({
      kind,
      label: KIND_LABEL[kind],
      count: pages.filter((page) => page.kind === kind).length,
    }))
    .filter((chip) => chip.count > 0);
}

/** "updated 5m ago", from an ISO time, as CodePress's labels say it. */
export function updatedLabel(iso: string | null, now: number): string | null {
  if (!iso) return null;
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return null;
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 45) return "updated just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `updated ${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `updated ${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `updated ${days}d ago`;
  return `updated ${new Date(then).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
}

/** "390 × 844", "390 px" with no height, or null. */
export function sizeLabel(viewport: PageViewport | null): string | null {
  if (!viewport || !(viewport.width > 0)) return null;
  return viewport.height
    ? `${Math.round(viewport.width)} × ${Math.round(viewport.height)}`
    : `${Math.round(viewport.width)} px`;
}

/** The address of `pageKey` on this canvas: this page with `?node=`. */
export function nodeUrl(href: string, pageKey: string): string {
  const url = new URL(href);
  url.searchParams.set("node", pageKey);
  url.hash = "";
  return url.toString();
}

/** This page's address naming `pageKey`, or none with null. */
export function addressFor(href: string, pageKey: string | null): string {
  const url = new URL(href);
  if (pageKey) url.searchParams.set("node", pageKey);
  else url.searchParams.delete("node");
  return url.toString();
}
