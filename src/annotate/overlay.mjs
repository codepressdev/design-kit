/**
 * <design-kit-annotator> — Zero-dependency, closed Shadow-DOM live-app
 * annotation overlay with Browse <-> Annotate workflow, immediate per-step
 * snapshots, sessionStorage persistence, and pluggable Send to Fix.
 */

import {
  computePairwiseOverlaps,
  MAX_FREEHAND_POINTS,
  sanitizeRedlinePacket,
  sanitizeRoute,
} from "./sanitize.mjs";
import {
  captureViewportSnapshot,
  compositeAnnotationsOnImage,
} from "./snapshot.mjs";
import {
  buildCssSelector,
  DEFAULT_SOURCEMAP_TIMEOUT_MS,
  extractSourceHints,
} from "./source-hints.mjs";
import {
  createPostMessageBridge,
  dispatchRedlinePacket,
  DK_ANNOTATE_MSG,
  sanitizeRunUrl,
} from "./transport.mjs";

const HOST_TAG = "design-kit-annotator";
// The open overlay for each storage key. A closed overlay whose mark is
// still being captured hands its late results to the open one, which holds
// the restored queue in memory and would otherwise overwrite storage.
const liveOverlaysByStorageKey = new Map();
// Snapshots still being taken for each storage key's queue, whichever overlay
// started them, so Send in a reopened overlay waits for a closed one's marks.
const pendingEnrichmentsByStorageKey = new Map();
function pendingEnrichmentsFor(storageKey) {
  if (!storageKey) return new Set();
  let pending = pendingEnrichmentsByStorageKey.get(storageKey);
  if (!pending) {
    pending = new Set();
    pendingEnrichmentsByStorageKey.set(storageKey, pending);
  }
  return pending;
}
// How long the overlay stays hidden waiting for a host's captureScreenshot
// before it shows again and uses its own DOM capture instead.
const DEFAULT_HOST_CAPTURE_TIMEOUT_MS = 3000;
const DEFAULT_STORAGE_KEY = "design-kit:annotate:queue:v1";
const MAX_HISTORY_STEPS = 100;

// Focus targets whose own Cmd/Ctrl+Z (text undo, terminal or editor keys) the
// overlay's undo shortcut must never take over.
const NATIVE_UNDO_TARGET_SELECTOR = [
  ".xterm",
  ".xterm-helper-textarea",
  ".monaco-editor",
  ".cm-editor",
  "input",
  "textarea",
  "select",
  "[contenteditable='true']",
  "[contenteditable='']",
  "[role='textbox']",
].join(", ");

function isNativeUndoTarget(target) {
  if (!target || typeof target !== "object") return false;
  if (target.isContentEditable) return true;
  const tag =
    typeof target.tagName === "string" ? target.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (typeof target.closest === "function") {
    try {
      if (target.closest(NATIVE_UNDO_TARGET_SELECTOR)) return true;
    } catch {
      // ignore selector errors in non-standard DOM shims
    }
  }
  return false;
}

function isApplePlatform(win) {
  const nav = win?.navigator;
  const platform = String(nav?.userAgentData?.platform || nav?.platform || "");
  if (/mac|iphone|ipad|ipod/i.test(platform)) return true;
  return /Mac OS X|iPhone|iPad/.test(String(nav?.userAgent || ""));
}

/**
 * Classify a keydown as the overlay's undo/redo shortcut: Cmd/Ctrl+Z undoes;
 * Cmd/Ctrl+Shift+Z and Ctrl+Y redo. Returns null for anything else.
 */
function historyShortcutOf(event) {
  if (!event || event.altKey || event.isComposing) return null;
  const meta = Boolean(event.metaKey);
  const ctrl = Boolean(event.ctrlKey);
  if (meta === ctrl) return null;
  const key = String(event.key || "").toLowerCase();
  if (key === "z") return event.shiftKey ? "redo" : "undo";
  if (key === "y" && ctrl && !event.shiftKey) return "redo";
  return null;
}

// The host target menu beside Send to Fix (see `listTargets`).
const TARGET_KINDS = new Set(["new", "project", "chat"]);
const TARGET_SEARCH_DEBOUNCE_MS = 250;
const TARGET_SEARCH_MIN_CHARS = 2;
const TARGET_MENU_MAX_HEIGHT = 380;
const TARGET_MENU_WIDTH = 340;
// lucide icons (ISC licence), 24x24, stroke 2, currentColor.
const LUCIDE_NETWORK = [
  ["rect", { x: "16", y: "16", width: "6", height: "6", rx: "1" }],
  ["rect", { x: "2", y: "16", width: "6", height: "6", rx: "1" }],
  ["rect", { x: "9", y: "2", width: "6", height: "6", rx: "1" }],
  ["path", { d: "M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3" }],
  ["path", { d: "M12 12V8" }],
];
const LUCIDE_MESSAGE_SQUARE = [
  [
    "path",
    {
      d: "M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z",
    },
  ],
];

/**
 * Keep the well-formed targets a host listed, as fresh plain objects:
 * `{ id, kind, label, detail?, badge? }`. Anything else is dropped.
 */
function normalizeAnnotateTargets(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const id = typeof entry.id === "string" ? entry.id : "";
    const label = typeof entry.label === "string" ? entry.label : "";
    if (!id || !label || seen.has(id) || !TARGET_KINDS.has(entry.kind)) {
      continue;
    }
    seen.add(id);
    const target = { id, kind: entry.kind, label };
    if (typeof entry.detail === "string" && entry.detail) {
      target.detail = entry.detail;
    }
    if (typeof entry.badge === "string" && entry.badge) {
      target.badge = entry.badge;
    }
    out.push(target);
  }
  return out;
}

/** Case-insensitive match of a filter on a target's label and detail. */
function annotateTargetMatches(target, query) {
  const q = String(query || "")
    .trim()
    .toLowerCase();
  if (!q) return true;
  return (
    target.label.toLowerCase().includes(q) ||
    (target.detail || "").toLowerCase().includes(q)
  );
}

const OVERLAY_CSS = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483647;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  color: #f4f4f5;
}
*, *::before, *::after {
  box-sizing: border-box;
}
.dk-root {
  position: fixed;
  inset: 0;
  pointer-events: none;
}
.dk-capture {
  position: fixed;
  inset: 0;
  pointer-events: auto;
  cursor: crosshair;
  touch-action: none;
  box-shadow: inset 0 0 0 3px rgba(239, 68, 68, 0.85);
  z-index: 1;
}
.dk-capture[data-tool="pin"] {
  touch-action: pan-y;
}
.dk-capture[hidden] {
  display: none;
  pointer-events: none;
}
.dk-mode-banner {
  display: none;
  position: fixed;
  top: max(8px, env(safe-area-inset-top));
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100vw - 16px);
  min-height: 36px;
  padding: 6px 14px;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: 999px;
  background: rgba(24, 24, 27, 0.96);
  border: 1.5px solid #ef4444;
  color: #fafafa;
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.2;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
  pointer-events: auto;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  user-select: none;
  z-index: 6;
}
.dk-mode-banner[hidden] {
  display: none !important;
}
.dk-mode-banner-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: #ef4444;
  flex-shrink: 0;
}
.dk-mode-banner-sub {
  color: #fca5a5;
  font-weight: 500;
}
.dk-svg-layer {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 2;
}
.dk-markers {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 3;
}
.dk-marker {
  position: fixed;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  background: #ef4444;
  color: #ffffff;
  border: 2px solid #ffffff;
  font-size: 11px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 2px 8px rgba(0,0,0,0.45);
  pointer-events: auto;
  cursor: pointer;
  padding: 0;
  line-height: 1;
}
.dk-hover,
.dk-target-outline {
  position: fixed;
  pointer-events: none;
  border-radius: 4px;
  z-index: 2;
}
.dk-hover {
  border: 2px solid #2563eb;
  background: rgba(37, 99, 235, 0.08);
}
.dk-hover[hidden] {
  display: none;
}
.dk-hover-label {
  position: absolute;
  left: -2px;
  bottom: 100%;
  margin-bottom: 2px;
  max-width: 320px;
  padding: 2px 6px;
  border-radius: 4px;
  background: #2563eb;
  color: #ffffff;
  font-size: 11px;
  font-weight: 600;
  line-height: 16px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dk-hover-label[data-below] {
  bottom: auto;
  top: 100%;
  margin: 2px 0 0;
}
.dk-target-outline {
  border: 1.5px dashed #ef4444;
}
.dk-dock {
  transition: transform 140ms ease-out;
}
.dk-dock {
  position: fixed;
  right: 8px;
  bottom: 8px;
  max-width: calc(100vw - 16px);
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  pointer-events: none;
  z-index: 5;
}
.dk-bar {
  pointer-events: auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  max-width: calc(100vw - 16px);
  border-radius: 12px;
  background: #18181b;
  color: #f4f4f5;
  border: 1px solid #3f3f46;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  font-size: 12px;
  user-select: none;
}
.dk-bar.dk-dragging {
  cursor: grabbing;
}
.dk-bar-primary,
.dk-bar-secondary {
  display: contents;
}
.dk-drag-handle {
  order: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 24px;
  color: #71717a;
  cursor: grab;
  touch-action: none;
  flex-shrink: 0;
  border-radius: 4px;
  font-size: 13px;
  letter-spacing: -1px;
  line-height: 1;
}
.dk-seg {
  order: 2;
}
.dk-tools {
  order: 3;
}
.dk-btn-undo {
  order: 4;
}
.dk-btn-redo {
  order: 5;
}
.dk-count {
  order: 6;
}
.dk-btn-copy {
  order: 7;
}
.dk-btn-send {
  order: 8;
}
.dk-btn-popout {
  order: 9;
}
.dk-btn-collapse {
  order: 10;
}
.dk-drag-handle:hover {
  color: #e4e4e7;
  background: #27272a;
}
.dk-bar.dk-dragging .dk-drag-handle {
  cursor: grabbing;
}
.dk-dock[data-dk-dock-hidden="true"] {
  display: none;
}
.dk-dock.dk-pip-dock {
  position: static;
  right: auto;
  bottom: auto;
  left: auto;
  top: auto;
  max-width: 100%;
  width: 100%;
  align-items: flex-start;
}
.dk-dock.dk-pip-dock .dk-bar {
  max-width: 100%;
  width: 100%;
  border-radius: 0;
  border: none;
  box-shadow: none;
}
.dk-seg {
  display: inline-flex;
  align-items: center;
  background: #09090b;
  border: 1px solid #27272a;
  border-radius: 8px;
  padding: 2px;
  gap: 2px;
}
.dk-btn {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: #d4d4d8;
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.2;
  padding: 5px 8px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
}
.dk-btn:hover {
  background: #27272a;
  color: #ffffff;
}
.dk-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  background: transparent;
  color: #d4d4d8;
}
.dk-btn[aria-pressed="true"],
.dk-btn[aria-selected="true"] {
  background: #27272a;
  color: #ffffff;
  border-color: #52525b;
}
.dk-btn-annotate[aria-selected="true"] {
  background: #ef4444;
  color: #ffffff;
  border-color: #ef4444;
}
.dk-tools {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
}
.dk-tools[hidden] {
  display: none;
}
.dk-count {
  font-size: 11px;
  font-weight: 600;
  color: #fca5a5;
  padding: 0 4px;
  white-space: nowrap;
}
.dk-btn-send {
  background: #ef4444;
  color: #ffffff;
  border-color: #ef4444;
  font-weight: 600;
}
.dk-btn-send:hover:not(:disabled) {
  background: #dc2626;
}
.dk-btn-send:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.dk-btn-subtle {
  border-color: #3f3f46;
  color: #e4e4e7;
}
/* Send to Fix with a host target menu: the main button and its ▾ as one
   split button. Only built when the host passes listTargets. */
.dk-split {
  order: 8;
  display: inline-flex;
  align-items: stretch;
  flex-shrink: 0;
}
.dk-split .dk-btn-send {
  order: 0;
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}
.dk-btn-chev {
  appearance: none;
  background: #ef4444;
  color: #ffffff;
  border: 1px solid #ef4444;
  border-left-color: rgba(252, 165, 165, 0.5);
  border-radius: 0 6px 6px 0;
  font-family: inherit;
  font-size: 12px;
  font-weight: 700;
  line-height: 1.2;
  padding: 5px 7px;
  cursor: pointer;
}
.dk-btn-chev:hover:not(:disabled),
.dk-btn-chev[aria-expanded="true"] {
  background: #dc2626;
}
.dk-btn-chev:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.dk-menu {
  position: absolute;
  z-index: 1;
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  width: 340px;
  max-width: calc(100vw - 16px);
  max-height: 380px;
  padding: 6px;
  border-radius: 12px;
  background: #18181b;
  border: 1px solid #3f3f46;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  color: #f4f4f5;
  font-size: 12px;
  text-align: left;
}
.dk-menu[hidden] {
  display: none;
}
.dk-menu-title {
  margin: 8px 8px 4px;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #a1a1aa;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dk-menu-title,
.dk-menu-filter-wrap {
  flex-shrink: 0;
}
.dk-menu-filter-wrap {
  padding: 2px 4px 6px;
}
.dk-menu-filter {
  display: block;
  width: 100%;
  background: #09090b;
  border: 1px solid #3f3f46;
  border-radius: 7px;
  color: #f4f4f5;
  font-family: inherit;
  font-size: 12px;
  padding: 6px 8px;
  outline: none;
}
.dk-menu-filter:focus {
  border-color: #71717a;
}
.dk-menu-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.dk-menu-item {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
  padding: 7px 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: 12px;
  line-height: 1.3;
  text-align: left;
  cursor: pointer;
}
.dk-menu-item:hover,
.dk-menu-item[data-active="true"] {
  background: #27272a;
}
.dk-menu-icon {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  color: #a1a1aa;
}
.dk-menu-item[data-kind="project"] .dk-menu-icon {
  color: #60a5fa;
}
.dk-menu-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: #ef4444;
}
.dk-menu-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dk-menu-sub {
  display: block;
  color: #a1a1aa;
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dk-menu-badge {
  flex-shrink: 0;
  max-width: 40%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid #3f3f46;
  color: #d4d4d8;
}
.dk-menu-item:not([data-kind="new"]) .dk-menu-badge {
  border-color: rgba(245, 158, 11, 0.5);
  color: #fcd34d;
}
.dk-menu-divider {
  height: 1px;
  margin: 4px 6px;
  background: #27272a;
}
.dk-menu-note {
  padding: 8px;
  color: #a1a1aa;
  overflow-wrap: anywhere;
}
.dk-menu-note[data-tone="error"] {
  color: #fca5a5;
}
.dk-dock.dk-pip-dock .dk-menu {
  position: static;
  width: 100%;
  max-width: 100%;
  max-height: none;
}
.dk-chips {
  pointer-events: auto;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 4px;
  max-width: calc(100vw - 16px);
}
.dk-chips[hidden] {
  display: none;
}
.dk-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: calc(100vw - 24px);
  padding: 3px 8px;
  border-radius: 999px;
  background: #18181b;
  border: 1px solid #3f3f46;
  color: #e4e4e7;
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dk-chip-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border-radius: 999px;
  background: #ef4444;
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
  flex-shrink: 0;
}
.dk-chip-del {
  appearance: none;
  border: none;
  background: transparent;
  color: #a1a1aa;
  cursor: pointer;
  padding: 0 2px;
  font-size: 12px;
  line-height: 1;
}
.dk-chip-del:hover {
  color: #ffffff;
}
.dk-toast {
  pointer-events: auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  max-width: calc(100vw - 16px);
  padding: 8px 10px;
  border-radius: 10px;
  background: #18181b;
  border: 1px solid #3f3f46;
  color: #f4f4f5;
  font-size: 12px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
}
.dk-toast[hidden] {
  display: none;
}
.dk-toast-ok {
  border-color: #16a34a;
  background: #052e16;
  color: #dcfce7;
}
.dk-toast-err {
  border-color: #dc2626;
  background: #450a0a;
  color: #fee2e2;
}
.dk-toast a {
  color: #86efac;
  font-weight: 600;
  text-decoration: underline;
  white-space: nowrap;
}
.dk-popover {
  position: fixed;
  pointer-events: auto;
  width: 264px;
  max-width: calc(100vw - 16px);
  padding: 10px;
  border-radius: 10px;
  background: #18181b;
  border: 1px solid #3f3f46;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  color: #f4f4f5;
  display: flex;
  flex-direction: column;
  gap: 8px;
  z-index: 7;
}
.dk-popover[hidden] {
  display: none;
}
.dk-popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  font-size: 11px;
  color: #a1a1aa;
  cursor: grab;
  user-select: none;
  touch-action: none;
}
.dk-popover-head span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.dk-popover-head:active {
  cursor: grabbing;
}
.dk-popover textarea {
  width: 100%;
  min-height: 56px;
  resize: vertical;
  border-radius: 6px;
  border: 1px solid #3f3f46;
  background: #09090b;
  color: #fafafa;
  font-family: inherit;
  font-size: 12px;
  padding: 6px 8px;
}
.dk-popover-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}
.dk-launcher {
  pointer-events: auto;
  align-self: flex-end;
  padding: 6px 10px;
  border-radius: 999px;
  background: #18181b;
  color: #fafafa;
  border: 1px solid #3f3f46;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
}
.dk-launcher[hidden] {
  display: none;
}
@media (max-width: 640px), (pointer: coarse) {
  .dk-mode-banner {
    display: inline-flex;
  }
  .dk-marker {
    width: 28px;
    height: 28px;
    font-size: 12px;
  }
}
@media (max-width: 767px), (pointer: coarse) {
  .dk-menu-filter {
    font-size: 16px;
  }
  .dk-popover textarea {
    font-size: 16px;
    line-height: 1.4;
    padding: 8px 10px;
  }
}
@media (max-width: 640px) {
  .dk-dock:not(.dk-pip-dock) {
    left: 8px;
    right: 8px;
    bottom: max(8px, env(safe-area-inset-bottom));
    max-width: none;
    align-items: stretch;
  }
  .dk-dock:not(.dk-pip-dock) .dk-bar {
    flex-direction: column;
    flex-wrap: nowrap;
    align-items: stretch;
    gap: 6px;
    padding: 8px;
    max-width: 100%;
    width: 100%;
    border-radius: 14px;
  }
  .dk-dock:not(.dk-pip-dock) .dk-drag-handle {
    display: none;
  }
  .dk-dock:not(.dk-pip-dock) .dk-bar-primary {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .dk-dock:not(.dk-pip-dock) .dk-bar-primary > * {
    order: 0;
  }
  .dk-dock:not(.dk-pip-dock) .dk-bar-primary .dk-btn {
    min-height: 36px;
    padding: 6px 10px;
    border-radius: 7px;
    flex-shrink: 0;
  }
  .dk-dock:not(.dk-pip-dock) .dk-bar-primary .dk-btn-send {
    margin-left: auto;
  }
  .dk-dock:not(.dk-pip-dock) .dk-bar-primary .dk-split {
    margin-left: auto;
  }
  .dk-dock:not(.dk-pip-dock) .dk-bar-primary .dk-split .dk-btn-send {
    margin-left: 0;
    border-radius: 7px 0 0 7px;
  }
  .dk-dock:not(.dk-pip-dock) .dk-bar-primary .dk-btn-chev {
    min-height: 36px;
    padding: 6px 9px;
    border-radius: 0 7px 7px 0;
  }
  .dk-dock:not(.dk-pip-dock) .dk-menu-item {
    min-height: 40px;
  }
  .dk-dock:not(.dk-pip-dock) .dk-count-unit {
    display: none;
  }
  .dk-dock:not(.dk-pip-dock) .dk-bar-secondary {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
    padding-top: 6px;
    border-top: 1px solid #27272a;
    min-width: 0;
  }
  .dk-dock:not(.dk-pip-dock) .dk-bar-secondary::-webkit-scrollbar {
    display: none;
  }
  .dk-dock:not(.dk-pip-dock) .dk-bar-secondary > * {
    order: 0;
    flex-shrink: 0;
  }
  .dk-dock:not(.dk-pip-dock) .dk-bar-secondary .dk-tools {
    flex-wrap: nowrap;
    gap: 4px;
  }
  .dk-dock:not(.dk-pip-dock) .dk-bar-secondary .dk-btn {
    min-height: 32px;
    padding: 5px 9px;
    border-radius: 7px;
    flex-shrink: 0;
  }
  .dk-dock:not(.dk-pip-dock) .dk-bar[data-mode="browse"] .dk-bar-secondary {
    display: none;
  }
  .dk-dock:not(.dk-pip-dock) .dk-chips {
    justify-content: flex-start;
    max-width: 100%;
    /* One row that scrolls sideways: a wrapping tray grows the docked
       toolbar with every mark and climbs over the page (and the phone
       drawer's foot) it is meant to leave free. */
    flex-wrap: nowrap;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
  }
  .dk-dock:not(.dk-pip-dock) .dk-chips {
    min-height: 32px;
  }
  .dk-dock:not(.dk-pip-dock) .dk-chips .dk-chip {
    flex-shrink: 0;
    max-width: min(240px, 70vw);
    min-height: 32px;
    padding: 1px 2px 1px 10px;
    font-size: 12px;
  }
  .dk-dock:not(.dk-pip-dock) .dk-chips .dk-chip-del {
    min-width: 28px;
    min-height: 28px;
    font-size: 15px;
  }
  /* Keep the chips row's room while there are no marks, so the first mark
     does not make the docked toolbar taller (32px row + the dock's 6px gap). */
  .dk-dock:not(.dk-pip-dock) .dk-chips[hidden] + .dk-bar {
    margin-top: 38px;
  }
  .dk-dock:not(.dk-pip-dock) .dk-toast {
    max-width: 100%;
  }
  .dk-popover {
    padding: 12px;
    border-radius: 12px;
    border-color: #52525b;
    gap: 10px;
  }
  .dk-popover-head {
    font-size: 12px;
    cursor: default;
  }
  .dk-popover-actions .dk-btn {
    min-height: 36px;
    padding: 6px 12px;
  }
}
@media (max-width: 360px) {
  .dk-dock:not(.dk-pip-dock) .dk-bar {
    padding: 6px;
  }
  .dk-dock:not(.dk-pip-dock) .dk-bar-primary {
    gap: 4px;
  }
  .dk-dock:not(.dk-pip-dock) .dk-bar-primary .dk-btn {
    padding: 6px 7px;
  }
}
`;

function detectTheme(doc, win, pref) {
  if (pref === "dark" || pref === "light") return pref;
  try {
    const html = doc.documentElement;
    const body = doc.body;
    const attr =
      html?.getAttribute("data-theme") ||
      body?.getAttribute("data-theme") ||
      html?.getAttribute("data-color-scheme") ||
      "";
    if (
      /dark/i.test(attr) ||
      html?.classList?.contains("dark") ||
      body?.classList?.contains("dark")
    ) {
      return "dark";
    }
    if (/light/i.test(attr)) return "light";
    if (win?.matchMedia?.("(prefers-color-scheme: dark)")?.matches) {
      return "dark";
    }
  } catch {
    // ignore
  }
  return "light";
}

function currentRoute(win) {
  try {
    const loc = win?.location;
    if (!loc) return "/";
    return sanitizeRoute(`${loc.pathname || "/"}${loc.search || ""}`);
  } catch {
    return "/";
  }
}

function currentViewport(win, doc) {
  return {
    width: Math.max(
      1,
      Math.round(win?.innerWidth || doc?.documentElement?.clientWidth || 1280),
    ),
    height: Math.max(
      1,
      Math.round(win?.innerHeight || doc?.documentElement?.clientHeight || 800),
    ),
    dpr: Number(win?.devicePixelRatio) || 1,
  };
}

function currentVisualViewport(win, doc) {
  const fallback = currentViewport(win, doc);
  const vv = win?.visualViewport;
  if (!vv || typeof vv.width !== "number" || typeof vv.height !== "number") {
    return {
      width: fallback.width,
      height: fallback.height,
      offsetLeft: 0,
      offsetTop: 0,
    };
  }
  return {
    width: Math.max(1, Math.round(vv.width)),
    height: Math.max(1, Math.round(vv.height)),
    offsetLeft: Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0,
    offsetTop: Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0,
  };
}

function rectsIntersect(a, b) {
  return !(
    a.x + a.width <= b.x ||
    b.x + b.width <= a.x ||
    a.y + a.height <= b.y ||
    b.y + b.height <= a.y
  );
}

function findOverlapsInRegion(doc, regionRect, ignoreHost) {
  if (
    !doc?.body ||
    !regionRect ||
    regionRect.width < 2 ||
    regionRect.height < 2
  ) {
    return { maxOverlapPx: 0, pairs: [], primaryEl: null };
  }

  const candidates = [];
  const win = doc.defaultView || globalThis;
  const all = doc.body.querySelectorAll("*");
  let count = 0;

  for (const el of all) {
    if (count >= 400) break;
    if (el === ignoreHost || ignoreHost?.contains?.(el)) continue;
    const tag = String(el.tagName || "").toLowerCase();
    if (tag === "script" || tag === "style" || tag === "noscript") continue;
    let r;
    try {
      r = el.getBoundingClientRect();
    } catch {
      continue;
    }
    if (!r || r.width <= 0 || r.height <= 0) continue;
    const box = { x: r.left, y: r.top, width: r.width, height: r.height };
    if (!rectsIntersect(box, regionRect)) continue;
    let cs;
    try {
      cs = win.getComputedStyle(el);
    } catch {
      cs = null;
    }
    if (cs && (cs.display === "none" || cs.visibility === "hidden")) continue;

    // Only compare leaf-ish or positioned/interactive elements so containers don't falsely overlap children.
    const hasElementChildren = el.children && el.children.length > 0;
    const isLeafOrControl =
      !hasElementChildren ||
      tag === "button" ||
      tag === "a" ||
      tag === "input" ||
      tag === "select" ||
      tag === "textarea" ||
      el.hasAttribute("data-testid");

    if (isLeafOrControl) {
      candidates.push({ el, selector: buildCssSelector(el), rect: box });
      count += 1;
    }
  }

  // Filter out direct ancestor-descendant pairs before pairwise overlap math.
  const entries = [];
  for (let i = 0; i < candidates.length; i += 1) {
    entries.push(candidates[i]);
  }

  const nonNestedPairs = [];
  let maxOverlapPx = 0;
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      if (
        entries[i].el.contains(entries[j].el) ||
        entries[j].el.contains(entries[i].el)
      ) {
        continue;
      }
      const res = computePairwiseOverlaps([entries[i], entries[j]], 1);
      if (res.pairs.length > 0) {
        if (res.maxOverlapPx > maxOverlapPx) maxOverlapPx = res.maxOverlapPx;
        nonNestedPairs.push(res.pairs[0]);
      }
    }
  }

  nonNestedPairs.sort((a, b) => (b.overlapArea || 0) - (a.overlapArea || 0));
  return {
    maxOverlapPx,
    pairs: nonNestedPairs.slice(0, 8),
    primaryEl: entries[0]?.el || null,
  };
}

/**
 * Mount the live-app `<design-kit-annotator>` overlay into a browser document.
 */
// The App build stamps host elements with `data-cp="<id>"` (org-pages element
// map); the backend resolves the id to a file and line.
const CP_ID_RE = /^[0-9a-z]{1,32}$/;
// The smallest box Pin targets; a smaller hit (an icon glyph, a hairline)
// gives way to the next element under the pointer.
const MIN_TARGET_PX = 8;
// How long the pointer rests on an element the docked toolbar covers before
// the toolbar moves to the other edge.
const DEFAULT_DOCK_DODGE_DWELL_MS = 250;

/**
 * The `data-cp` id on `el` or its nearest tagged ancestor, or "".
 */
export function cpIdOf(el) {
  let cur = el;
  for (let steps = 0; cur && steps < 64; steps += 1) {
    const value =
      typeof cur.getAttribute === "function"
        ? cur.getAttribute("data-cp")
        : null;
    if (value && CP_ID_RE.test(value)) return value;
    cur = cur.parentElement || null;
  }
  return "";
}

function isRootElement(el) {
  const tag = String(el?.tagName || "").toLowerCase();
  return tag === "html" || tag === "body";
}

function isTransparentColor(value) {
  const v = String(value || "").replace(/\s+/g, "");
  return !v || v === "transparent" || /^rgba\([^)]*,0(\.0+)?\)$/.test(v);
}

// A positioned layer over (nearly) the whole viewport that paints nothing:
// a click-catcher, a portal root, a gradient-free overlay. It sits above the
// page in hit-testing but is not what anyone points at.
function isTransparentPageLayer(el, win, vw, vh) {
  if (isRootElement(el)) return false;
  const r = el.getBoundingClientRect();
  if (r.width < vw * 0.9 || r.height < vh * 0.9) return false;
  let cs;
  try {
    cs = win.getComputedStyle(el);
  } catch {
    return false;
  }
  if (cs.position !== "fixed" && cs.position !== "absolute") return false;
  if (!isTransparentColor(cs.backgroundColor)) return false;
  return !cs.backgroundImage || cs.backgroundImage === "none";
}

/**
 * Pick the page element a pointer at a point means, from the
 * `elementsFromPoint` stack (topmost first): skip the overlay's own nodes and
 * transparent full-page layers, then take the innermost element with a box
 * at least 8x8.
 */
export function pickPageTarget(stack, { isOwn, win, viewport }) {
  const candidates = [];
  for (const el of stack || []) {
    if (!el || el.nodeType !== 1 || isOwn(el)) continue;
    candidates.push(el);
  }
  const vw = viewport?.width || 0;
  const vh = viewport?.height || 0;
  const real = candidates.filter(
    (el) => !isTransparentPageLayer(el, win, vw, vh),
  );
  const pool = real.length > 0 ? real : candidates;
  for (const el of pool) {
    const r = el.getBoundingClientRect();
    if (r.width >= MIN_TARGET_PX && r.height >= MIN_TARGET_PX) return el;
  }
  return pool[0] || null;
}

/**
 * A short label for a target: tag, then its id or first class.
 */
export function describeTarget(el) {
  if (!el) return "";
  const tag = String(el.tagName || "").toLowerCase();
  if (el.id && typeof el.id === "string") return `${tag}#${el.id}`.slice(0, 60);
  const className = typeof el.className === "string" ? el.className : "";
  const classes = className
    .trim()
    .split(/\s+/)
    .filter((c) => c && !c.includes(":"))
    .slice(0, 2);
  return (classes.length ? `${tag}.${classes.join(".")}` : tag).slice(0, 60);
}

// The nearest ancestor of `el` that can scroll further in the wheel's
// direction, or null when only the document can.
function scrollableAncestor(el, dx, dy, win, doc) {
  const docScroller = doc.scrollingElement || doc.documentElement;
  for (let cur = el; cur && cur !== docScroller && !isRootElement(cur); ) {
    let cs = null;
    try {
      cs = win.getComputedStyle(cur);
    } catch {
      cs = null;
    }
    if (cs) {
      const canY =
        /(auto|scroll|overlay)/.test(cs.overflowY) &&
        cur.scrollHeight > cur.clientHeight + 1 &&
        (dy > 0
          ? cur.scrollTop + cur.clientHeight < cur.scrollHeight - 1
          : dy < 0 && cur.scrollTop > 0);
      const canX =
        /(auto|scroll|overlay)/.test(cs.overflowX) &&
        cur.scrollWidth > cur.clientWidth + 1 &&
        (dx > 0
          ? cur.scrollLeft + cur.clientWidth < cur.scrollWidth - 1
          : dx < 0 && cur.scrollLeft > 0);
      if (canY || canX) return cur;
    }
    cur = cur.parentElement || (cur.getRootNode?.()?.host ?? null);
  }
  return null;
}

export function mountAnnotator(options = {}) {
  const doc =
    options.document ||
    (typeof globalThis.document === "object" ? globalThis.document : null);
  const win =
    doc?.defaultView ||
    (typeof globalThis.window === "object" ? globalThis.window : null);
  if (!doc || !win) {
    throw new Error("mountAnnotator requires a browser document");
  }

  const container = options.container || doc.body || doc.documentElement;
  const storageKey =
    options.storageKey === false
      ? null
      : String(options.storageKey || DEFAULT_STORAGE_KEY);
  const sourceMapTimeoutMs =
    options.sourceMapTimeoutMs ?? DEFAULT_SOURCEMAP_TIMEOUT_MS;
  const sourceMapCache = new Map();
  const snapshotTimeoutMs = options.snapshotTimeoutMs;
  const captureScreenshotTimeoutMs =
    options.captureScreenshotTimeoutMs ?? DEFAULT_HOST_CAPTURE_TIMEOUT_MS;
  const dockDodgeDwellMs =
    options.dockDodgeDwellMs ?? DEFAULT_DOCK_DODGE_DWELL_MS;

  let mode = options.initialMode === "annotate" ? "annotate" : "browse";
  let tool =
    options.initialTool === "box" ||
    options.initialTool === "arrow" ||
    options.initialTool === "freehand"
      ? options.initialTool
      : "pin";
  let open = options.initialOpen !== false;
  let sending = false;
  let activePopoverItemId = null;
  let items = [];
  let destroyed = false;
  // In-memory undo/redo history of queue snapshots. Each entry is the
  // `items` array as it was before (undo) or after (redo) a user change;
  // item objects are never mutated in place, so a shallow copy is enough.
  let undoStack = [];
  let redoStack = [];
  // Shape being drawn (pointer down, not yet released) in Annotate mode.
  let draft = null;
  // Pinned elements still on the page, by item id, with the pin's offset
  // inside each, so markers follow their element when it scrolls. In memory
  // only: a queue restored from storage keeps its marks at their points.
  const liveTargets = new Map();
  const applePlatform = isApplePlatform(win);

  // Restore persisted queue from sessionStorage
  if (storageKey) {
    try {
      const saved = win.sessionStorage?.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          items = parsed.map((it, idx) => ({ ...it, index: idx + 1 }));
        }
      }
    } catch {
      // ignore storage errors
    }
  }

  // Late hints and snapshot from an overlay closed while it captured.
  function applyLatePatch(id, patch) {
    if (destroyed) return false;
    if (!patchItem(id, patch)) return true;
    persistQueue();
    render();
    options.onItemsChange?.(items.slice());
    return true;
  }
  if (storageKey) liveOverlaysByStorageKey.set(storageKey, applyLatePatch);

  function persistQueue() {
    if (!storageKey) return;
    try {
      win.sessionStorage?.setItem(storageKey, JSON.stringify(items));
    } catch {
      // Retry without PNG payloads if sessionStorage quota is exceeded
      try {
        const slim = items.map((it) => {
          const copy = { ...it };
          delete copy.snapshot;
          return copy;
        });
        win.sessionStorage?.setItem(storageKey, JSON.stringify(slim));
      } catch {
        // ignore
      }
    }
  }

  // Create host with CLOSED Shadow Root
  const host = doc.createElement(HOST_TAG);
  host.setAttribute("data-design-kit-annotator", "1");
  const shadow = host.attachShadow({ mode: "closed" });

  // Plain typing in the overlay's own fields stays inside it. Outside the
  // closed root a key arrives retargeted to the host, so a host shortcut
  // that only spares keys from fields (the plan canvas's Space-to-pan)
  // would take the note's spaces (#25258). Keys with Ctrl/Meta/Alt still
  // reach the host for its own shortcuts (Cmd/Ctrl+Shift+X), and Escape
  // still does, already handled by the overlay's capture-phase listener.
  const keepTypingInside = (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Escape") return;
    const path =
      typeof event.composedPath === "function" ? event.composedPath() : [];
    if (isNativeUndoTarget(path[0] || event.target)) event.stopPropagation();
  };
  for (const type of ["keydown", "keypress", "keyup"]) {
    shadow.addEventListener(type, keepTypingInside);
  }

  const styleEl = doc.createElement("style");
  styleEl.textContent = OVERLAY_CSS;
  shadow.appendChild(styleEl);

  const root = doc.createElement("div");
  root.className = "dk-root";
  shadow.appendChild(root);

  const captureLayer = doc.createElement("div");
  captureLayer.className = "dk-capture";
  captureLayer.hidden = true;
  root.appendChild(captureLayer);

  const modeBanner = doc.createElement("button");
  modeBanner.type = "button";
  modeBanner.className = "dk-mode-banner";
  modeBanner.setAttribute("aria-label", "Switch to Browse mode");
  modeBanner.hidden = true;
  const modeBannerDot = doc.createElement("span");
  modeBannerDot.className = "dk-mode-banner-dot";
  modeBannerDot.setAttribute("aria-hidden", "true");
  const modeBannerText = doc.createElement("span");
  modeBannerText.textContent = "Annotating";
  const modeBannerSub = doc.createElement("span");
  modeBannerSub.className = "dk-mode-banner-sub";
  modeBannerSub.textContent = "· Tap to Browse";
  modeBanner.append(modeBannerDot, modeBannerText, modeBannerSub);
  root.appendChild(modeBanner);

  const svgNs = "http://www.w3.org/2000/svg";
  const svgLayer = doc.createElementNS(svgNs, "svg");
  svgLayer.setAttribute("class", "dk-svg-layer");
  const committedSvgGroup = doc.createElementNS(svgNs, "g");
  committedSvgGroup.setAttribute("class", "dk-svg-committed");
  const draftSvgGroup = doc.createElementNS(svgNs, "g");
  draftSvgGroup.setAttribute("class", "dk-svg-draft");
  svgLayer.appendChild(committedSvgGroup);
  svgLayer.appendChild(draftSvgGroup);
  root.appendChild(svgLayer);

  const markersLayer = doc.createElement("div");
  markersLayer.className = "dk-markers";
  root.appendChild(markersLayer);

  // Outline of the element a Pin would select, shown in Annotate mode while
  // a mouse or pen hovers the page.
  const hoverBox = doc.createElement("div");
  hoverBox.className = "dk-hover";
  hoverBox.hidden = true;
  const hoverLabel = doc.createElement("span");
  hoverLabel.className = "dk-hover-label";
  hoverBox.appendChild(hoverLabel);
  root.appendChild(hoverBox);

  // Note popover
  const popover = doc.createElement("div");
  popover.className = "dk-popover";
  popover.hidden = true;
  const popHead = doc.createElement("div");
  popHead.className = "dk-popover-head";
  const popTitle = doc.createElement("span");
  const popClose = doc.createElement("button");
  popClose.type = "button";
  popClose.className = "dk-chip-del";
  popClose.textContent = "×";
  popClose.setAttribute("aria-label", "Close note");
  popHead.append(popTitle, popClose);

  const popInput = doc.createElement("textarea");
  popInput.placeholder = "Describe what should change…";
  popInput.setAttribute("aria-label", "Annotation note");

  const popActions = doc.createElement("div");
  popActions.className = "dk-popover-actions";
  const popCancel = doc.createElement("button");
  popCancel.type = "button";
  popCancel.className = "dk-btn dk-btn-subtle";
  popCancel.textContent = "Done";
  const popSave = doc.createElement("button");
  popSave.type = "button";
  popSave.className = "dk-btn dk-btn-send";
  popSave.textContent = "Save note";
  popActions.append(popCancel, popSave);

  popover.append(popHead, popInput, popActions);
  root.appendChild(popover);

  // Floating dock (toast + chips + bar + launcher)
  const dock = doc.createElement("div");
  dock.className = "dk-dock";
  root.appendChild(dock);

  const toast = doc.createElement("div");
  toast.className = "dk-toast";
  toast.setAttribute("role", "status");
  toast.hidden = true;
  const toastText = doc.createElement("span");
  const toastLink = doc.createElement("a");
  toastLink.target = "_blank";
  toastLink.rel = "noopener noreferrer";
  toastLink.hidden = true;
  const toastDismiss = doc.createElement("button");
  toastDismiss.type = "button";
  toastDismiss.className = "dk-chip-del";
  toastDismiss.textContent = "×";
  toastDismiss.setAttribute("aria-label", "Dismiss status");
  toast.append(toastText, toastLink, toastDismiss);
  dock.appendChild(toast);
  toastLink.addEventListener("click", (event) => {
    if (!toastLink.href) return;
    event.preventDefault();
    openRun();
  });

  const chipsWrap = doc.createElement("div");
  chipsWrap.className = "dk-chips";
  chipsWrap.hidden = true;
  dock.appendChild(chipsWrap);

  const bar = doc.createElement("div");
  bar.className = "dk-bar";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Screen annotator");
  dock.appendChild(bar);

  const dragHandle = doc.createElement("span");
  dragHandle.className = "dk-drag-handle";
  dragHandle.textContent = "⋮⋮";
  dragHandle.setAttribute("role", "presentation");
  dragHandle.setAttribute("aria-label", "Drag annotator toolbar");
  dragHandle.title = "Drag to move toolbar";

  const modeSeg = doc.createElement("div");
  modeSeg.className = "dk-seg";
  modeSeg.setAttribute("role", "tablist");
  const btnBrowse = doc.createElement("button");
  btnBrowse.type = "button";
  btnBrowse.className = "dk-btn";
  btnBrowse.textContent = "Browse";
  const btnAnnotate = doc.createElement("button");
  btnAnnotate.type = "button";
  btnAnnotate.className = "dk-btn dk-btn-annotate";
  btnAnnotate.textContent = "Annotate";
  modeSeg.append(btnBrowse, btnAnnotate);

  const toolsWrap = doc.createElement("div");
  toolsWrap.className = "dk-tools";
  const toolButtons = {};
  const toolDefs = [
    ["pin", "Pin"],
    ["box", "Region Box"],
    ["arrow", "Move Arrow"],
    ["freehand", "Freehand"],
  ];
  for (const [id, label] of toolDefs) {
    const b = doc.createElement("button");
    b.type = "button";
    b.className = "dk-btn";
    b.textContent = label;
    b.addEventListener("click", () => setTool(id));
    toolButtons[id] = b;
    toolsWrap.appendChild(b);
  }

  const shortcutMod = applePlatform ? "⌘" : "Ctrl+";
  const btnUndo = doc.createElement("button");
  btnUndo.type = "button";
  btnUndo.className = "dk-btn dk-btn-undo";
  btnUndo.textContent = "Undo";
  btnUndo.title = `Undo (${shortcutMod}Z)`;
  btnUndo.setAttribute("aria-label", "Undo");
  btnUndo.disabled = true;

  const btnRedo = doc.createElement("button");
  btnRedo.type = "button";
  btnRedo.className = "dk-btn dk-btn-redo";
  btnRedo.textContent = "Redo";
  btnRedo.title = applePlatform ? "Redo (⇧⌘Z)" : "Redo (Ctrl+Shift+Z)";
  btnRedo.setAttribute("aria-label", "Redo");
  btnRedo.disabled = true;

  const countBadge = doc.createElement("span");
  countBadge.className = "dk-count";
  const countNum = doc.createElement("span");
  countNum.className = "dk-count-num";
  const countUnit = doc.createElement("span");
  countUnit.className = "dk-count-unit";
  countBadge.append(countNum, countUnit);

  const btnCopy = doc.createElement("button");
  btnCopy.type = "button";
  btnCopy.className = "dk-btn dk-btn-subtle dk-btn-copy";
  btnCopy.textContent = "Copy";
  btnCopy.title = "Copy redline packet";

  const btnSend = doc.createElement("button");
  btnSend.type = "button";
  btnSend.className = "dk-btn dk-btn-send";
  btnSend.textContent = "Send to Fix";

  // Host target menu: a ▾ joined to Send to Fix that lists where to send.
  // Built only when the host passes listTargets (and an onSubmit to send
  // with); without them the toolbar's DOM is exactly as before.
  const hasTargetMenu =
    typeof options.listTargets === "function" &&
    typeof options.onSubmit === "function";
  const hasTargetSearch =
    hasTargetMenu && typeof options.searchTargets === "function";
  let menuOpen = false;
  // The last list listTargets gave (normalized); undefined until one arrives.
  let listedTargets;
  // "loading" | "ready" | "error"
  let menuLoad = "ready";
  let menuQuery = "";
  let menuActive = -1;
  let menuRows = [];
  let menuListSeq = 0;
  let menuSearch = { status: "idle", query: "", results: [] };
  let menuSearchSeq = 0;
  let menuSearchTimer = null;
  let menuSearchAbort = null;
  let menuDocs = [];
  let splitWrap = null;
  let btnChevron = null;
  let targetMenu = null;
  let menuTitle = null;
  let menuFilter = null;
  let menuList = null;
  if (hasTargetMenu) {
    splitWrap = doc.createElement("span");
    splitWrap.className = "dk-split";
    btnChevron = doc.createElement("button");
    btnChevron.type = "button";
    btnChevron.className = "dk-btn-chev";
    btnChevron.textContent = "▾";
    btnChevron.setAttribute("aria-label", "Choose where to send");
    btnChevron.setAttribute("aria-haspopup", "menu");
    btnChevron.setAttribute("aria-expanded", "false");
    btnChevron.title = "Choose where to send";
    splitWrap.append(btnSend, btnChevron);

    targetMenu = doc.createElement("div");
    targetMenu.className = "dk-menu";
    targetMenu.hidden = true;
    targetMenu.setAttribute("role", "dialog");
    targetMenu.setAttribute("aria-label", "Choose where to send");
    menuTitle = doc.createElement("div");
    menuTitle.className = "dk-menu-title";
    const filterWrap = doc.createElement("div");
    filterWrap.className = "dk-menu-filter-wrap";
    menuFilter = doc.createElement("input");
    menuFilter.type = "text";
    menuFilter.className = "dk-menu-filter";
    menuFilter.placeholder = "Filter chats and projects";
    menuFilter.autocomplete = "off";
    menuFilter.spellcheck = false;
    menuFilter.setAttribute("aria-label", "Filter chats and projects");
    menuFilter.setAttribute("aria-autocomplete", "list");
    filterWrap.appendChild(menuFilter);
    menuList = doc.createElement("div");
    menuList.className = "dk-menu-list";
    menuList.setAttribute("role", "menu");
    menuList.setAttribute("aria-label", "Where to send");
    menuList.id = "dk-target-menu-list";
    menuFilter.setAttribute("aria-controls", menuList.id);
    targetMenu.append(menuTitle, filterWrap, menuList);
  }

  const canDocPip =
    typeof win.documentPictureInPicture?.requestWindow === "function";
  const hasHostPopOut = typeof options.onPopOut === "function";
  const btnPopOut = doc.createElement("button");
  btnPopOut.type = "button";
  btnPopOut.className = "dk-btn dk-btn-popout";
  btnPopOut.textContent = "↗";
  btnPopOut.title = "Pop out toolbar outside app window";
  btnPopOut.setAttribute("aria-label", "Pop out toolbar");
  btnPopOut.hidden = !(canDocPip || hasHostPopOut);

  const btnCollapse = doc.createElement("button");
  btnCollapse.type = "button";
  btnCollapse.className = "dk-btn dk-btn-collapse";
  btnCollapse.textContent = "×";
  btnCollapse.setAttribute("aria-label", "Collapse annotator");

  const barPrimary = doc.createElement("div");
  barPrimary.className = "dk-bar-primary";
  barPrimary.append(
    dragHandle,
    modeSeg,
    countBadge,
    splitWrap || btnSend,
    btnPopOut,
    btnCollapse,
  );

  const barSecondary = doc.createElement("div");
  barSecondary.className = "dk-bar-secondary";
  barSecondary.append(toolsWrap, btnUndo, btnRedo, btnCopy);

  bar.append(barPrimary, barSecondary);
  if (targetMenu) dock.insertBefore(targetMenu, bar);

  const launcher = doc.createElement("button");
  launcher.type = "button";
  launcher.className = "dk-launcher";
  launcher.textContent = "Annotate";
  launcher.hidden = true;
  dock.appendChild(launcher);

  // Control map for coordinate queries (without exposing closed shadowRoot)
  const controls = {
    "mode-banner": modeBanner,
    "mode-browse": btnBrowse,
    "mode-annotate": btnAnnotate,
    "tool-pin": toolButtons.pin,
    "tool-box": toolButtons.box,
    "tool-arrow": toolButtons.arrow,
    "tool-freehand": toolButtons.freehand,
    "send-fix": btnSend,
    ...(btnChevron
      ? { "send-target": btnChevron, "target-menu": targetMenu }
      : {}),
    undo: btnUndo,
    redo: btnRedo,
    "copy-packet": btnCopy,
    "pop-out": btnPopOut,
    "drag-handle": dragHandle,
    collapse: btnCollapse,
    launcher,
    "note-input": popInput,
    "note-save": popSave,
    popover,
    toast,
    "toast-link": toastLink,
    bar,
  };

  // Undo, Redo and Copy toasts hide on their own: on phones the dock sits
  // over the page's bottom edge (the drawer's foot), and a toast that stayed
  // until dismissed would cover it. Send to Fix toasts keep their run link
  // until dismissed. `toastAutoHideMs` lets tests and hosts change the delay
  // (0 keeps every toast until dismissed).
  const toastAutoHideMs =
    typeof options.toastAutoHideMs === "number" && options.toastAutoHideMs >= 0
      ? options.toastAutoHideMs
      : 4000;
  let toastTimer = null;
  let toastAutoHides = false;
  function showToast(kind, message, runUrl, { autoHide = false } = {}) {
    if (toastTimer !== null) win.clearTimeout(toastTimer);
    toastTimer = null;
    toastAutoHides = autoHide && toastAutoHideMs > 0;
    if (toastAutoHides) {
      toastTimer = win.setTimeout(() => {
        toastTimer = null;
        hideToast();
      }, toastAutoHideMs);
    }
    toast.className =
      kind === "ok"
        ? "dk-toast dk-toast-ok"
        : kind === "error"
          ? "dk-toast dk-toast-err"
          : "dk-toast";
    toastText.textContent = message;
    const safeUrl = resolveRunUrl(runUrl);
    if (safeUrl) {
      toastLink.href = safeUrl;
      toastLink.textContent = "Open run ↗";
      toastLink.hidden = false;
    } else {
      toastLink.hidden = true;
      toastLink.removeAttribute("href");
    }
    toast.hidden = false;
  }

  function hideToast() {
    if (toastTimer !== null) win.clearTimeout(toastTimer);
    toastTimer = null;
    toastAutoHides = false;
    toast.hidden = true;
  }

  /**
   * Resolve a run URL to an absolute http(s) URL. A relative path resolves
   * against `options.runUrlBase` or the host page's own address — never the
   * document the toast happens to sit in (a popped-out toolbar's document is
   * `about:blank`). Unsafe schemes resolve to undefined.
   */
  function resolveRunUrl(rawUrl) {
    const safe = sanitizeRunUrl(rawUrl);
    if (!safe) return undefined;
    try {
      const base =
        typeof options.runUrlBase === "string" && options.runUrlBase
          ? options.runUrlBase
          : win.location.href;
      const resolved = new URL(safe, base);
      if (resolved.protocol === "http:" || resolved.protocol === "https:") {
        return resolved.href;
      }
    } catch {
      // fall through
    }
    return undefined;
  }

  /** The toast's absolute run URL, or "" when no run link is showing. */
  function currentRunUrl() {
    return toast.hidden || toastLink.hidden ? "" : toastLink.href || "";
  }

  /**
   * Open the run the toast links to: through the host's `onOpenRun` when
   * given, otherwise in a new tab opened from the host page's window (so a
   * popped-out toolbar never navigates its own `about:blank` window).
   */
  function openRun() {
    const url = currentRunUrl();
    if (!url) return false;
    if (typeof options.onOpenRun === "function") {
      try {
        options.onOpenRun(url);
      } catch {
        // host handler errors must not break the overlay
      }
      return true;
    }
    try {
      win.open(url, "_blank", "noopener,noreferrer");
    } catch {
      // popup blocked or unavailable
    }
    return true;
  }

  let lastPopoverAnchor = { x: 16, y: 16 };

  function clampPopover(anchorX, anchorY) {
    const vp = currentViewport(win, doc);
    const pad = 8;
    if (vp.width <= 640) {
      const vv = currentVisualViewport(win, doc);
      const sheetWidth = Math.max(120, Math.min(vp.width, vv.width) - pad * 2);
      popover.style.width = `${sheetWidth}px`;
      popover.style.maxWidth = `${sheetWidth}px`;
      popover.style.left = `${Math.round(vv.offsetLeft + pad)}px`;
      popover.style.top = `${Math.round(vv.offsetTop + pad)}px`;
      const rect = popover.getBoundingClientRect();
      const h = rect.height || 160;
      let bottomLimit = vv.offsetTop + vv.height;
      if (!bar.hidden && !dockHidden && !pipWindow) {
        const barRect = bar.getBoundingClientRect();
        if (
          barRect.height > 0 &&
          barRect.top > vv.offsetTop + pad &&
          barRect.top < bottomLimit
        ) {
          bottomLimit = barRect.top;
        }
      }
      const top = Math.max(vv.offsetTop + pad, bottomLimit - h - pad);
      popover.style.top = `${Math.round(top)}px`;
      return;
    }
    popover.style.width = "";
    const maxW = Math.max(120, vp.width - pad * 2);
    popover.style.maxWidth = `${maxW}px`;
    popover.style.left = `${pad}px`;
    popover.style.top = `${pad}px`;
    const rect = popover.getBoundingClientRect();
    const w = Math.min(rect.width || 264, maxW);
    const h = rect.height || 132;
    const left = Math.max(pad, Math.min(anchorX + 12, vp.width - w - pad));
    const top = Math.max(pad, Math.min(anchorY + 12, vp.height - h - pad));
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  }

  function openPopoverForItem(item, anchorX, anchorY) {
    activePopoverItemId = item.id;
    lastPopoverAnchor = { x: anchorX, y: anchorY };
    popTitle.textContent = `#${item.index} · ${item.kind} · ${item.route}`;
    popInput.value = item.note || "";
    popover.hidden = false;
    clampPopover(anchorX, anchorY);
    focusNote();
  }

  function focusNote() {
    try {
      popInput.focus({ preventScroll: true });
    } catch {
      popInput.focus();
    }
  }

  function closePopover() {
    activePopoverItemId = null;
    // Drop focus from the note so a hidden textarea never keeps swallowing
    // keys (the undo shortcut leaves focused text fields alone).
    const focused = shadow.activeElement;
    if (focused && popover.contains(focused)) focused.blur?.();
    popover.hidden = true;
  }

  function saveActiveNote() {
    if (!activePopoverItemId) return;
    const idx = items.findIndex((i) => i.id === activePopoverItemId);
    if (idx !== -1) {
      const item = items[idx];
      const nextNote = popInput.value.trim();
      if ((item.note || "") !== nextNote) {
        recordHistory(`edited note #${item.index}`);
        // Replace the item object so history snapshots keep the old note.
        items = items.slice();
        items[idx] = { ...item, note: nextNote };
        persistQueue();
        render();
        options.onItemsChange?.(items.slice());
      }
    }
    closePopover();
  }

  function describeItem(item) {
    const kind =
      item.kind === "box"
        ? "region"
        : item.kind === "arrow"
          ? "arrow"
          : item.kind === "freehand"
            ? "drawing"
            : "pin";
    return `${kind} #${item.index}`;
  }

  /** Save the queue as it is now, before a user change, as one undo step. */
  function recordHistory(label) {
    undoStack.push({ items: items.slice(), label });
    if (undoStack.length > MAX_HISTORY_STEPS) {
      undoStack.splice(0, undoStack.length - MAX_HISTORY_STEPS);
    }
    redoStack = [];
  }

  function resetHistory() {
    undoStack = [];
    redoStack = [];
  }

  function applyHistorySnapshot(snapshotItems) {
    items = snapshotItems.map((it, idx) =>
      it.index === idx + 1 ? it : { ...it, index: idx + 1 },
    );
    if (
      activePopoverItemId &&
      !items.some((it) => it.id === activePopoverItemId)
    ) {
      closePopover();
    }
    persistQueue();
    render();
    options.onItemsChange?.(items.slice());
  }

  function undo() {
    if (draft) {
      draft = null;
      clearDraftSvg();
      return true;
    }
    const entry = undoStack.pop();
    if (!entry) return false;
    if (!popover.hidden) closePopover();
    redoStack.push({ items: items.slice(), label: entry.label });
    applyHistorySnapshot(entry.items);
    showToast("pending", `Undid: ${entry.label}`, undefined, {
      autoHide: true,
    });
    render();
    return true;
  }

  function redo() {
    const entry = redoStack.pop();
    if (!entry) return false;
    if (!popover.hidden) closePopover();
    undoStack.push({ items: items.slice(), label: entry.label });
    applyHistorySnapshot(entry.items);
    showToast("pending", `Redid: ${entry.label}`, undefined, {
      autoHide: true,
    });
    render();
    return true;
  }

  // Hit-test the page element under a point, ignoring the annotator and
  // transparent full-page layers (see pickPageTarget).
  function hitTestElement(x, y) {
    const prevCapture = captureLayer.style.pointerEvents;
    captureLayer.style.pointerEvents = "none";
    const isOwn = (el) => el === host || host.contains(el);
    let found = null;
    try {
      const stack =
        typeof doc.elementsFromPoint === "function"
          ? doc.elementsFromPoint(x, y)
          : [];
      found = pickPageTarget(stack, {
        isOwn,
        win,
        viewport: currentViewport(win, doc),
      });
      if (!found && typeof doc.elementFromPoint === "function") {
        const single = doc.elementFromPoint(x, y);
        if (single && !isOwn(single)) found = single;
      }
    } finally {
      captureLayer.style.pointerEvents = prevCapture;
    }
    return found;
  }

  // `base` stepped up `depth` parents (Alt+wheel, Alt+click), stopping
  // below <body>.
  function ancestorAt(base, depth) {
    let el = base;
    for (let i = 0; el && i < depth; i += 1) {
      const parent = el.parentElement;
      if (!parent || isRootElement(parent)) break;
      el = parent;
    }
    return el;
  }

  // Hover state for Pin: the element hit at the pointer (`base`), how many
  // parents up the person stepped, and the element that gives (`el`).
  let hover = null;
  function updateHover(x, y) {
    const base = hitTestElement(x, y);
    if (!base) {
      hover = null;
    } else if (!hover || hover.base !== base) {
      hover = { base, depth: 0, el: base, x, y };
    } else {
      hover.x = x;
      hover.y = y;
    }
    drawHover();
  }
  function stepHover(delta) {
    if (!hover) return;
    const nextDepth = Math.max(0, hover.depth + delta);
    // Stop counting once the walk reaches the top: Alt+wheel down then
    // comes straight back.
    if (delta > 0 && ancestorAt(hover.base, nextDepth) === hover.el) return;
    hover.depth = nextDepth;
    drawHover();
  }
  function clearHover() {
    hover = null;
    hoverBox.hidden = true;
  }
  function drawHover() {
    if (!hover || !open || mode !== "annotate" || tool !== "pin" || draft) {
      hoverBox.hidden = true;
      maybeDodgeDock(null);
      return;
    }
    hover.el = ancestorAt(hover.base, hover.depth);
    const r = hover.el.getBoundingClientRect();
    hoverBox.style.left = `${Math.round(r.left)}px`;
    hoverBox.style.top = `${Math.round(r.top)}px`;
    hoverBox.style.width = `${Math.max(0, Math.round(r.width))}px`;
    hoverBox.style.height = `${Math.max(0, Math.round(r.height))}px`;
    hoverLabel.textContent = describeTarget(hover.el);
    hoverLabel.toggleAttribute("data-below", r.top < 22);
    hoverBox.hidden = false;
    maybeDodgeDock(hover.el);
  }

  // The docked toolbar moves to the other edge while the pointer rests on an
  // element it covers, so nothing under it is out of reach in Annotate mode.
  // It comes back once the pointer is on something it does not cover. Not on
  // phones (the dock stays on the bottom edge there; the page gets scroll
  // room instead) or when popped out.
  let dockDodge = null; // { home: DOMRect, offset }
  let dockDodgeTimer = null;
  function clearDockDodgeTimer() {
    if (dockDodgeTimer !== null) win.clearTimeout(dockDodgeTimer);
    dockDodgeTimer = null;
  }
  function undodgeDock() {
    clearDockDodgeTimer();
    if (!dockDodge) return;
    dockDodge = null;
    dock.style.removeProperty("transform");
    dock.removeAttribute("data-dodged");
  }
  function dockCovers(el, home) {
    const r = el.getBoundingClientRect();
    const vp = currentViewport(win, doc);
    const left = Math.max(0, r.left);
    const top = Math.max(0, r.top);
    const right = Math.min(vp.width, r.right);
    const bottom = Math.min(vp.height, r.bottom);
    const visible = Math.max(0, right - left) * Math.max(0, bottom - top);
    if (visible <= 0) return false;
    const ix = Math.max(
      0,
      Math.min(right, home.right) - Math.max(left, home.left),
    );
    const iy = Math.max(
      0,
      Math.min(bottom, home.bottom) - Math.max(top, home.top),
    );
    return (ix * iy) / visible >= 0.25;
  }
  function maybeDodgeDock(el) {
    if (
      !el ||
      pipWindow ||
      dockHidden ||
      bar.hidden ||
      dock.ownerDocument !== doc ||
      isCoarseOrNarrowViewport()
    ) {
      if (!el) clearDockDodgeTimer();
      else undodgeDock();
      return;
    }
    const home = dockDodge ? dockDodge.home : dock.getBoundingClientRect();
    if (home.width <= 0 || home.height <= 0) return;
    if (!dockCovers(el, home)) {
      undodgeDock();
      return;
    }
    if (dockDodge || dockDodgeTimer !== null) return;
    dockDodgeTimer = win.setTimeout(() => {
      dockDodgeTimer = null;
      if (destroyed || dockDodge || !hover?.el) return;
      const now = dock.getBoundingClientRect();
      if (!dockCovers(hover.el, now)) return;
      const vp = currentViewport(win, doc);
      const offset =
        now.top + now.height / 2 > vp.height / 2
          ? 8 - now.top
          : vp.height - 8 - now.bottom;
      dockDodge = { home: now, offset };
      dock.style.transform = `translateY(${Math.round(offset)}px)`;
      dock.setAttribute("data-dodged", "1");
    }, dockDodgeDwellMs);
  }

  function clearDraftSvg() {
    while (draftSvgGroup.firstChild)
      draftSvgGroup.removeChild(draftSvgGroup.firstChild);
  }

  function appendArrowSvg(targetGroup, x1, y1, x2, y2, itemId) {
    const line = doc.createElementNS(svgNs, "line");
    line.setAttribute("x1", String(x1));
    line.setAttribute("y1", String(y1));
    line.setAttribute("x2", String(x2));
    line.setAttribute("y2", String(y2));
    line.setAttribute("stroke", "#ef4444");
    line.setAttribute("stroke-width", "3");
    if (itemId) line.setAttribute("data-item-id", itemId);
    targetGroup.appendChild(line);

    const dist = Math.hypot(x2 - x1, y2 - y1);
    if (dist >= 4) {
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const headLen = 12;
      const p1x = x2 - headLen * Math.cos(angle - Math.PI / 6);
      const p1y = y2 - headLen * Math.sin(angle - Math.PI / 6);
      const p2x = x2 - headLen * Math.cos(angle + Math.PI / 6);
      const p2y = y2 - headLen * Math.sin(angle + Math.PI / 6);
      const head = doc.createElementNS(svgNs, "polygon");
      head.setAttribute("points", `${x2},${y2} ${p1x},${p1y} ${p2x},${p2y}`);
      head.setAttribute("fill", "#ef4444");
      if (itemId) head.setAttribute("data-item-id", itemId);
      targetGroup.appendChild(head);
    }
  }

  function renderCommittedShapes() {
    while (committedSvgGroup.firstChild) {
      committedSvgGroup.removeChild(committedSvgGroup.firstChild);
    }
    if (!open) return;

    const routeNow = currentRoute(win);
    for (const item of items) {
      if (item.route !== routeNow) continue;
      if (
        item.kind === "freehand" &&
        Array.isArray(item.points) &&
        item.points.length > 1
      ) {
        const poly = doc.createElementNS(svgNs, "polyline");
        poly.setAttribute(
          "points",
          item.points.map((p) => `${p.x},${p.y}`).join(" "),
        );
        poly.setAttribute("fill", "none");
        poly.setAttribute("stroke", "#ef4444");
        poly.setAttribute("stroke-width", "3");
        poly.setAttribute("stroke-linecap", "round");
        poly.setAttribute("stroke-linejoin", "round");
        poly.setAttribute("data-item-id", item.id);
        committedSvgGroup.appendChild(poly);
      } else if (item.kind === "box" && item.rect) {
        const r = doc.createElementNS(svgNs, "rect");
        r.setAttribute("x", String(item.rect.x));
        r.setAttribute("y", String(item.rect.y));
        r.setAttribute("width", String(item.rect.width));
        r.setAttribute("height", String(item.rect.height));
        r.setAttribute("fill", "rgba(239, 68, 68, 0.14)");
        r.setAttribute("stroke", "#ef4444");
        r.setAttribute("stroke-width", "2");
        r.setAttribute("stroke-dasharray", "6 4");
        r.setAttribute("data-item-id", item.id);
        committedSvgGroup.appendChild(r);
      } else if (item.kind === "arrow") {
        const fromPt = item.from?.rect
          ? {
              x: item.from.rect.x + item.from.rect.width / 2,
              y: item.from.rect.y + item.from.rect.height / 2,
            }
          : item.point;
        const toPt = item.to?.rect
          ? {
              x: item.to.rect.x + item.to.rect.width / 2,
              y: item.to.rect.y + item.to.rect.height / 2,
            }
          : item.toPoint;
        if (fromPt && toPt) {
          appendArrowSvg(
            committedSvgGroup,
            fromPt.x,
            fromPt.y,
            toPt.x,
            toPt.y,
            item.id,
          );
        }
      }
    }
  }

  function renderDraftPreview(draft) {
    clearDraftSvg();
    if (!draft) return;

    if (draft.kind === "box") {
      const x = Math.min(draft.startX, draft.curX);
      const y = Math.min(draft.startY, draft.curY);
      const w = Math.abs(draft.curX - draft.startX);
      const h = Math.abs(draft.curY - draft.startY);
      const r = doc.createElementNS(svgNs, "rect");
      r.setAttribute("x", String(x));
      r.setAttribute("y", String(y));
      r.setAttribute("width", String(w));
      r.setAttribute("height", String(h));
      r.setAttribute("fill", "rgba(239, 68, 68, 0.14)");
      r.setAttribute("stroke", "#ef4444");
      r.setAttribute("stroke-width", "2");
      r.setAttribute("stroke-dasharray", "6 4");
      draftSvgGroup.appendChild(r);
    } else if (draft.kind === "arrow") {
      appendArrowSvg(
        draftSvgGroup,
        draft.startX,
        draft.startY,
        draft.curX,
        draft.curY,
        null,
      );
    } else if (draft.kind === "freehand" && draft.points.length > 1) {
      const poly = doc.createElementNS(svgNs, "polyline");
      poly.setAttribute(
        "points",
        draft.points.map((p) => `${p.x},${p.y}`).join(" "),
      );
      poly.setAttribute("fill", "none");
      poly.setAttribute("stroke", "#ef4444");
      poly.setAttribute("stroke-width", "3");
      poly.setAttribute("stroke-linecap", "round");
      poly.setAttribute("stroke-linejoin", "round");
      draftSvgGroup.appendChild(poly);
    }
  }

  function isCoarseOrNarrowViewport() {
    const vp = currentViewport(win, doc);
    if (vp.width <= 640) return true;
    try {
      return Boolean(win.matchMedia?.("(pointer: coarse)")?.matches);
    } catch {
      return false;
    }
  }

  function renderMarkers() {
    while (markersLayer.firstChild)
      markersLayer.removeChild(markersLayer.firstChild);
    if (!open) return;

    const routeNow = currentRoute(win);
    const vp = currentViewport(win, doc);
    const markerSize = isCoarseOrNarrowViewport() ? 28 : 22;
    const half = markerSize / 2;
    const pad = half;

    for (const item of items) {
      if (item.route !== routeNow) continue;
      let ax = 20;
      let ay = 20;
      // A pin whose element is still on the page follows it as the page or
      // an inner container scrolls; its marker hides while the element is
      // out of view, so it never sits on something else.
      const live = liveTargets.get(item.id);
      if (live && !live.el.isConnected) liveTargets.delete(item.id);
      if (live && live.el.isConnected) {
        const r = live.el.getBoundingClientRect();
        ax = r.left + live.dx;
        ay = r.top + live.dy;
        if (
          r.bottom <= 0 ||
          r.right <= 0 ||
          r.top >= vp.height ||
          r.left >= vp.width
        ) {
          continue;
        }
        // Clipped to the viewport, so a large target never spills past it.
        const left = Math.max(0, r.left);
        const top = Math.max(0, r.top);
        const outline = doc.createElement("div");
        outline.className = "dk-target-outline";
        outline.style.left = `${Math.round(left)}px`;
        outline.style.top = `${Math.round(top)}px`;
        outline.style.width = `${Math.round(Math.min(vp.width, r.right) - left)}px`;
        outline.style.height = `${Math.round(Math.min(vp.height, r.bottom) - top)}px`;
        markersLayer.appendChild(outline);
      } else if (item.point) {
        ax = item.point.x;
        ay = item.point.y;
      } else if (item.rect) {
        ax = item.rect.x;
        ay = item.rect.y;
      } else if (item.from?.rect) {
        ax = item.from.rect.x;
        ay = item.from.rect.y;
      } else if (item.points?.[0]) {
        ax = item.points[0].x;
        ay = item.points[0].y;
      }
      // Strictly clamp marker badge within [0, vp.width] x [0, vp.height]
      const cx = Math.max(pad, Math.min(ax, vp.width - pad));
      const cy = Math.max(pad, Math.min(ay, vp.height - pad));

      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "dk-marker";
      btn.textContent = String(item.index);
      btn.style.left = `${Math.round(cx - half)}px`;
      btn.style.top = `${Math.round(cy - half)}px`;
      btn.title = item.note || `#${item.index} (${item.kind})`;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openPopoverForItem(item, cx, cy);
      });
      markersLayer.appendChild(btn);
    }
  }

  function render() {
    if (destroyed) return;

    const annotateActive = open && mode === "annotate";
    bar.hidden = !open;
    bar.setAttribute("data-mode", mode);
    launcher.hidden = open || options.showLauncher === false;
    captureLayer.hidden = !annotateActive;
    captureLayer.setAttribute("data-tool", tool);
    if (!annotateActive || tool !== "pin") {
      clearHover();
      undodgeDock();
    }
    modeBanner.hidden = !annotateActive;

    btnBrowse.setAttribute("aria-selected", String(mode === "browse"));
    btnAnnotate.setAttribute("aria-selected", String(mode === "annotate"));
    toolsWrap.hidden = mode !== "annotate";

    for (const [id, b] of Object.entries(toolButtons)) {
      b.setAttribute("aria-pressed", String(tool === id));
    }

    const n = items.length;
    countNum.textContent = String(n);
    countUnit.textContent = n === 1 ? " redline" : " redlines";
    btnSend.disabled = sending || n === 0;
    btnCopy.disabled = n === 0;
    btnSend.textContent = sending ? "Sending…" : "Send to Fix";
    if (btnChevron) {
      btnChevron.disabled = sending || n === 0;
      if (menuOpen && (sending || n === 0 || !open)) closeTargetMenu();
      else if (menuOpen) renderTargetMenu();
    }
    btnUndo.disabled = sending || undoStack.length === 0;
    btnRedo.disabled = sending || redoStack.length === 0;

    // Render chip tray
    while (chipsWrap.firstChild) chipsWrap.removeChild(chipsWrap.firstChild);
    chipsWrap.hidden = !open || n === 0;
    for (const item of items) {
      const chip = doc.createElement("span");
      chip.className = "dk-chip";
      const num = doc.createElement("span");
      num.className = "dk-chip-num";
      num.textContent = String(item.index);
      const label = doc.createElement("span");
      const summary = item.note
        ? `${item.route} — ${item.note}`
        : `${item.route} · ${chipTargetLabel(item)}`;
      label.textContent = summary.slice(0, 64);
      const del = doc.createElement("button");
      del.type = "button";
      del.className = "dk-chip-del";
      del.textContent = "×";
      del.setAttribute("aria-label", `Remove redline ${item.index}`);
      del.addEventListener("click", () => removeItem(item.id));
      chip.append(num, label, del);
      chipsWrap.appendChild(chip);
    }

    renderCommittedShapes();
    renderMarkers();
    publishInsets();
    options.onStateChange?.(getStateSnapshot());
  }

  // The chip names the target itself: the last segment of its selector (the
  // full selector starts at an ancestor and would be cut off first).
  function chipTargetLabel(item) {
    const selector = String(item.selector || "");
    const own = selector.split(" > ").pop() || "";
    return own || item.kind;
  }

  // How much of the viewport's top and bottom edges the overlay's own chrome
  // covers: the Annotate mode banner at the top and the dock (chips and
  // toolbar; not the brief toast) when it sits on the bottom edge, as it
  // does on phones.
  // Published as CSS custom properties on the host page's root so a host can
  // keep content clear of them; the CodePress phone drawer pads itself by
  // them while Annotate is on so every drawer entry can still be pinned.
  //
  // The values are held steady while the overlay is open: they only grow,
  // and reset when the overlay closes, the window resizes or the dock leaves
  // the bottom edge. Marks sit at fixed screen points, so content that moved
  // whenever Browse hid the banner or shortened the toolbar would slide out
  // from under its marks. Removed on destroy.
  const INSET_TOP_VAR = "--dk-annotate-inset-top";
  const INSET_BOTTOM_VAR = "--dk-annotate-inset-bottom";
  let publishedInsets = "";
  let reservedTop = 0;
  let reservedBottom = 0;
  let reservedForHeight = 0;
  function dockCover(vh) {
    if (!bar.isConnected || bar.ownerDocument !== doc || pipWindow) return 0;
    if (bar.hidden || dockHidden) return 0;
    let topEdge = Infinity;
    let bottomEdge = -Infinity;
    for (const child of dock.children) {
      // The toast (Undo, Copy, Send to Fix) is brief: it floats over the page
      // rather than counting toward the held inset, which would move the
      // drawer for the rest of the session.
      if (child.hidden || child === toast || child === targetMenu) continue;
      const r = child.getBoundingClientRect();
      if (r.height <= 0) continue;
      // Margins count: the toolbar's margin reserves the chips row on phones.
      const cs = win.getComputedStyle(child);
      const top = r.top - (parseFloat(cs.marginTop) || 0);
      if (top < topEdge) topEdge = top;
      if (r.bottom > bottomEdge) bottomEdge = r.bottom;
    }
    // Only a dock on the bottom edge covers it; one dragged elsewhere leaves
    // the edge free.
    if (!Number.isFinite(topEdge) || bottomEdge < vh - 24) return 0;
    return Math.max(0, Math.ceil(vh - topEdge));
  }
  function publishInsets() {
    const rootStyle = doc.documentElement?.style;
    if (!rootStyle) return;
    const vh = win.innerHeight || doc.documentElement.clientHeight || 0;
    if (destroyed || !open) {
      reservedTop = 0;
      reservedBottom = 0;
    } else {
      if (vh !== reservedForHeight) {
        reservedForHeight = vh;
        reservedTop = 0;
        reservedBottom = 0;
      }
      if (!modeBanner.hidden && modeBanner.isConnected) {
        const r = modeBanner.getBoundingClientRect();
        if (r.height > 0 && r.top < vh / 2) {
          reservedTop = Math.max(reservedTop, Math.ceil(r.bottom));
        }
      }
      // A dock moved out of the pointer's way keeps its home edge's inset.
      if (!dockDodge) {
        const cover = dockCover(vh);
        reservedBottom = cover === 0 ? 0 : Math.max(reservedBottom, cover);
      }
    }
    syncScrollRoom(destroyed || !open ? 0 : reservedBottom);
    const key = destroyed ? "" : `${reservedTop}:${reservedBottom}`;
    if (key === publishedInsets) return;
    publishedInsets = key;
    if (destroyed) {
      rootStyle.removeProperty(INSET_TOP_VAR);
      rootStyle.removeProperty(INSET_BOTTOM_VAR);
      return;
    }
    rootStyle.setProperty(INSET_TOP_VAR, `${reservedTop}px`);
    rootStyle.setProperty(INSET_BOTTOM_VAR, `${reservedBottom}px`);
  }
  // Bottom scroll room equal to the dock's cover while the overlay is open, so
  // the last element on a scrolling page can be brought out from under the
  // toolbar. An empty block appended to <body>; removed on close and destroy.
  let scrollRoom = null;
  function syncScrollRoom(height) {
    const body = doc.body;
    if (!body || height <= 0) {
      scrollRoom?.remove();
      return;
    }
    if (!scrollRoom) {
      scrollRoom = doc.createElement("div");
      scrollRoom.setAttribute("data-design-kit-scroll-room", "");
      scrollRoom.setAttribute("aria-hidden", "true");
      scrollRoom.style.cssText =
        "display:block;flex:none;margin:0;padding:0;border:0;pointer-events:none;";
    }
    scrollRoom.style.height = `${height}px`;
    if (scrollRoom.parentNode !== body) body.appendChild(scrollRoom);
  }

  const insetObserver =
    typeof win.ResizeObserver === "function"
      ? new win.ResizeObserver(() => publishInsets())
      : null;

  // Capture-phase keyboard listener ONLY attached while Annotate mode is active
  let keydownAttached = false;
  function handleAnnotateKeydown(event) {
    if (event.key === "Escape") {
      if (menuOpen) {
        event.preventDefault();
        closeTargetMenu({ refocus: true });
      } else if (!popover.hidden) {
        event.preventDefault();
        closePopover();
      } else if (draft) {
        event.preventDefault();
        draft = null;
        clearDraftSvg();
      } else {
        setMode("browse");
      }
    }
  }

  // Undo/redo shortcut: attached while the overlay is open (either mode) on
  // the host document, and on the popped-out toolbar's document.
  function handleHistoryKeydown(event) {
    if (event.defaultPrevented || sending) return;
    const action = historyShortcutOf(event);
    if (!action) return;
    const path =
      typeof event.composedPath === "function" ? event.composedPath() : [];
    const target = path[0] || event.target;
    if (isNativeUndoTarget(target)) return;
    const ownerDoc = target?.ownerDocument || doc;
    if (isNativeUndoTarget(ownerDoc.activeElement)) return;
    const shadowFocus = shadow.activeElement;
    if (
      shadowFocus &&
      (isNativeUndoTarget(shadowFocus) ||
        (!popover.hidden && popover.contains(shadowFocus)))
    ) {
      return;
    }
    const handled = action === "undo" ? undo() : redo();
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  let historyKeydownAttached = false;
  let pipKeydownDoc = null;
  // Any scroll (the page or an inner container; scroll does not bubble, so
  // listen in the capture phase) moves pinned markers with their elements and
  // re-reads what is under a resting pointer, once per frame.
  let scrollAttached = false;
  let scrollFrame = null;
  function onAnyScroll() {
    if (scrollFrame !== null) return;
    const raf =
      typeof win.requestAnimationFrame === "function"
        ? win.requestAnimationFrame.bind(win)
        : (fn) => win.setTimeout(fn, 16);
    scrollFrame = raf(() => {
      scrollFrame = null;
      if (destroyed || !open) return;
      renderMarkers();
      if (hover && mode === "annotate") updateHover(hover.x, hover.y);
    });
  }
  function syncListeners() {
    const shouldAttach = open && mode === "annotate" && !destroyed;
    if (shouldAttach && !keydownAttached) {
      doc.addEventListener("keydown", handleAnnotateKeydown, true);
      keydownAttached = true;
    } else if (!shouldAttach && keydownAttached) {
      doc.removeEventListener("keydown", handleAnnotateKeydown, true);
      keydownAttached = false;
    }
    const shouldTrackScroll = open && !destroyed;
    if (shouldTrackScroll && !scrollAttached) {
      doc.addEventListener("scroll", onAnyScroll, {
        capture: true,
        passive: true,
      });
      scrollAttached = true;
    } else if (!shouldTrackScroll && scrollAttached) {
      doc.removeEventListener("scroll", onAnyScroll, { capture: true });
      scrollAttached = false;
    }
    const shouldAttachHistory = open && !destroyed;
    if (shouldAttachHistory && !historyKeydownAttached) {
      doc.addEventListener("keydown", handleHistoryKeydown, true);
      historyKeydownAttached = true;
    } else if (!shouldAttachHistory && historyKeydownAttached) {
      doc.removeEventListener("keydown", handleHistoryKeydown, true);
      historyKeydownAttached = false;
    }
    const nextPipDoc =
      shouldAttachHistory && pipWindow && !pipWindow.closed
        ? pipWindow.document
        : null;
    if (pipKeydownDoc !== nextPipDoc) {
      pipKeydownDoc?.removeEventListener("keydown", handleHistoryKeydown, true);
      nextPipDoc?.addEventListener("keydown", handleHistoryKeydown, true);
      pipKeydownDoc = nextPipDoc;
    }
  }

  // Pointer interaction on captureLayer (only active when mode === "annotate")

  captureLayer.addEventListener("pointerdown", (e) => {
    if (mode !== "annotate" || !open) return;
    // Starting a new mark dismisses a passing Undo/Redo/Copy toast.
    if (toastAutoHides && !toast.hidden) hideToast();
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const isTouchPin = e.pointerType === "touch" && tool === "pin";
    if (!isTouchPin) {
      e.preventDefault();
    }
    e.stopPropagation();

    const x = Math.round(e.clientX);
    const y = Math.round(e.clientY);
    let startEl = hitTestElement(x, y);
    if (tool === "pin" && startEl) {
      // Click selects exactly the outlined element: the hit itself, or the
      // ancestor Alt+wheel stepped to. Alt/Option+click takes one more step.
      const depth =
        (hover && hover.base === startEl ? hover.depth : 0) +
        (e.altKey ? 1 : 0);
      startEl = ancestorAt(startEl, depth);
    }
    hoverBox.hidden = true;

    draft = {
      kind: tool,
      pointerType: e.pointerType,
      startX: x,
      startY: y,
      curX: x,
      curY: y,
      startEl,
      points: [{ x, y }],
    };

    if (!isTouchPin) {
      try {
        captureLayer.setPointerCapture?.(e.pointerId);
      } catch {
        // ignore synthetic events without active pointerId
      }
    }
    renderDraftPreview(draft);
  });

  captureLayer.addEventListener("pointermove", (e) => {
    if (!draft) {
      if (e.pointerType !== "touch" && tool === "pin") {
        updateHover(Math.round(e.clientX), Math.round(e.clientY));
      }
      return;
    }
    if (!(draft.kind === "pin" && e.pointerType === "touch")) {
      e.preventDefault();
    }
    const x = Math.round(e.clientX);
    const y = Math.round(e.clientY);
    draft.curX = x;
    draft.curY = y;
    if (
      draft.kind === "freehand" &&
      draft.points.length < MAX_FREEHAND_POINTS
    ) {
      const prev = draft.points[draft.points.length - 1];
      if (!prev || Math.hypot(x - prev.x, y - prev.y) >= 3) {
        draft.points.push({ x, y });
      }
    }
    renderDraftPreview(draft);
  });

  // Completing a mark runs in two parts. Everything the note sheet needs is
  // synchronous, so the sheet opens and its field takes focus inside the
  // pointer event that finished the mark: iOS raises the keyboard only for a
  // focus() made while that touch's user activation is live, and an await
  // before it (source maps, the snapshot) loses it. Source hints and the
  // snapshot then attach to the mark when they resolve.
  function finalizeDraft(d) {
    clearDraftSvg();
    // A mark placed while another note is open keeps that note's text.
    if (activePopoverItemId) saveActiveNote();
    const route = currentRoute(win);
    const viewport = currentViewport(win, doc);
    const theme = detectTheme(doc, win, options.theme);
    const index = items.length + 1;
    const id = `rl-${Date.now()}-${index}`;

    const item = {
      id,
      index,
      kind: d.kind,
      note: "",
      route,
      createdAt: new Date().toISOString(),
      viewport,
      theme,
      sourceHints: [],
      owners: [],
    };

    let primaryEl = d.startEl;
    let anchorX = d.curX;
    let anchorY = d.curY;
    let endEl = null;

    if (d.kind === "pin") {
      item.point = { x: d.startX, y: d.startY };
      if (primaryEl && typeof primaryEl.getBoundingClientRect === "function") {
        const r = primaryEl.getBoundingClientRect();
        liveTargets.set(id, {
          el: primaryEl,
          dx: d.startX - r.left,
          dy: d.startY - r.top,
        });
        item.rect = {
          x: Math.round(r.left),
          y: Math.round(r.top),
          width: Math.round(r.width),
          height: Math.round(r.height),
        };
      }
      anchorX = d.startX;
      anchorY = d.startY;
    } else if (d.kind === "box") {
      const rx = Math.min(d.startX, d.curX);
      const ry = Math.min(d.startY, d.curY);
      const rw = Math.max(4, Math.abs(d.curX - d.startX));
      const rh = Math.max(4, Math.abs(d.curY - d.startY));
      item.rect = { x: rx, y: ry, width: rw, height: rh };
      const ov = findOverlapsInRegion(doc, item.rect, host);
      item.overlapPx = ov.maxOverlapPx;
      if (ov.pairs.length > 0) item.overlaps = ov.pairs;
      if (ov.primaryEl) primaryEl = ov.primaryEl;
      anchorX = rx + rw;
      anchorY = ry;
    } else if (d.kind === "arrow") {
      endEl = hitTestElement(d.curX, d.curY);
      const fromRect = d.startEl?.getBoundingClientRect?.();
      const toRect = endEl?.getBoundingClientRect?.();
      item.point = { x: d.startX, y: d.startY };
      item.toPoint = { x: d.curX, y: d.curY };
      const fromCp = cpIdOf(d.startEl);
      const toCp = cpIdOf(endEl);
      item.from = {
        selector: "",
        ...(fromCp ? { cp: fromCp } : {}),
        tag: d.startEl?.tagName?.toLowerCase?.() || "",
        rect: fromRect
          ? {
              x: Math.round(fromRect.left),
              y: Math.round(fromRect.top),
              width: Math.round(fromRect.width),
              height: Math.round(fromRect.height),
            }
          : { x: d.startX, y: d.startY, width: 1, height: 1 },
        sourceHints: [],
        owners: [],
      };
      item.to = {
        selector: "",
        ...(toCp ? { cp: toCp } : {}),
        tag: endEl?.tagName?.toLowerCase?.() || "",
        rect: toRect
          ? {
              x: Math.round(toRect.left),
              y: Math.round(toRect.top),
              width: Math.round(toRect.width),
              height: Math.round(toRect.height),
            }
          : { x: d.curX, y: d.curY, width: 1, height: 1 },
        sourceHints: [],
        owners: [],
      };
      anchorX = d.curX;
      anchorY = d.curY;
    } else if (d.kind === "freehand") {
      item.points = d.points.slice(0, MAX_FREEHAND_POINTS);
      item.point = item.points[0] || { x: d.startX, y: d.startY };
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const pt of item.points) {
        if (pt.x < minX) minX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y > maxY) maxY = pt.y;
      }
      if (Number.isFinite(minX) && maxX - minX > 2 && maxY - minY > 2) {
        item.rect = {
          x: Math.round(minX),
          y: Math.round(minY),
          width: Math.round(maxX - minX),
          height: Math.round(maxY - minY),
        };
      }
      const startTag = String(primaryEl?.tagName || "").toLowerCase();
      if (!primaryEl || startTag === "html" || startTag === "body") {
        // When the user circles an element starting on whitespace, hit-test
        // the center of the freehand bounding box and then the stroke midpoint.
        const probes = [];
        if (Number.isFinite(minX)) {
          probes.push({
            x: Math.round((minX + maxX) / 2),
            y: Math.round((minY + maxY) / 2),
          });
        }
        const midPt = item.points[Math.floor(item.points.length / 2)];
        if (midPt) probes.push(midPt);
        for (const probe of probes) {
          const hit = hitTestElement(probe.x, probe.y);
          const hitTag = String(hit?.tagName || "").toLowerCase();
          if (hit && hitTag !== "html" && hitTag !== "body") {
            primaryEl = hit;
            break;
          }
        }
      }
      anchorX = d.curX;
      anchorY = d.curY;
    }

    const cp = cpIdOf(primaryEl);
    if (cp) item.cp = cp;

    // Start the host's screenshot before the note sheet opens. The overlay
    // hides itself until the image arrives, so the base holds the page only
    // and the callouts are drawn on it once, by compositeAnnotationsOnImage.
    const baseShot = startHostCapture();

    recordHistory(`added ${describeItem(item)}`);
    items = [...items, item];
    persistQueue();
    render();
    options.onItemsChange?.(items.slice());
    openPopoverForItem(item, anchorX, anchorY);

    const enrichment = enrichItem(item, d, primaryEl, endEl, baseShot).catch(
      () => {},
    );
    pendingEnrichments.add(enrichment);
    void enrichment.finally(() => pendingEnrichments.delete(enrichment));
  }

  // Host captures in flight; the overlay is hidden while any is.
  let hostCapturesPending = 0;
  // Source hints and snapshots still being gathered for new marks. Each step
  // is bounded by its own timeout, so Send to Fix can wait for them.
  const pendingEnrichments = pendingEnrichmentsFor(storageKey);

  function setHiddenForCapture(hidden) {
    if (hidden) {
      host.style.setProperty("opacity", "0", "important");
      host.style.setProperty("transition", "none", "important");
    } else {
      host.style.removeProperty("opacity");
      host.style.removeProperty("transition");
    }
  }

  function startHostCapture() {
    if (typeof options.captureScreenshot !== "function") return null;
    hostCapturesPending += 1;
    setHiddenForCapture(true);
    let timer = null;
    const settle = () => {
      if (timer !== null) win.clearTimeout(timer);
      timer = null;
      hostCapturesPending = Math.max(0, hostCapturesPending - 1);
      if (hostCapturesPending === 0 && !destroyed) setHiddenForCapture(false);
    };
    let shot;
    try {
      shot = Promise.resolve(options.captureScreenshot({ overlay: host }));
    } catch {
      shot = Promise.resolve(null);
    }
    const timeout = new Promise((resolve) => {
      timer = win.setTimeout(() => resolve(null), captureScreenshotTimeoutMs);
    });
    // A shot that arrives after the timeout may show the overlay again, so
    // it is dropped in favour of the DOM capture.
    return Promise.race([shot.catch(() => null), timeout]).then(
      (value) => {
        settle();
        return typeof value === "string" && value ? value : null;
      },
      () => {
        settle();
        return null;
      },
    );
  }

  // Writes late metadata into the stored queue's copy of one mark, leaving
  // every other stored mark (possibly a newer overlay's) as it is.
  function patchStoredItem(id, patch) {
    if (!storageKey) return;
    try {
      const saved = win.sessionStorage?.getItem(storageKey);
      const stored = saved ? JSON.parse(saved) : null;
      if (!Array.isArray(stored)) return;
      const target = stored.find((it) => it && it.id === id);
      if (!target) return;
      Object.assign(target, patch);
      try {
        win.sessionStorage.setItem(storageKey, JSON.stringify(stored));
      } catch {
        delete target.snapshot;
        win.sessionStorage.setItem(storageKey, JSON.stringify(stored));
      }
    } catch {
      // ignore storage errors
    }
  }

  // Applies late metadata to every copy of a mark: the live list and the
  // undo/redo snapshots (a note saved before the metadata arrived copies it).
  function patchItem(id, patch) {
    const lists = [
      items,
      ...undoStack.map((e) => e.items),
      ...redoStack.map((e) => e.items),
    ];
    let live = false;
    for (const list of lists) {
      for (const it of list) {
        if (it && it.id === id) Object.assign(it, patch);
      }
    }
    for (const it of items) if (it.id === id) live = true;
    return live;
  }

  async function enrichItem(item, d, primaryEl, endEl, baseShot) {
    const patch = {};
    try {
      if (d.kind === "arrow") {
        const fromMeta = d.startEl
          ? await extractSourceHints(d.startEl, {
              timeoutMs: sourceMapTimeoutMs,
              sourceMapCache,
            })
          : null;
        const toMeta = endEl
          ? await extractSourceHints(endEl, {
              timeoutMs: sourceMapTimeoutMs,
              sourceMapCache,
            })
          : null;
        patch.from = {
          ...item.from,
          selector: fromMeta?.selector || "",
          sourceHints: fromMeta?.sourceHints || [],
          owners: fromMeta?.owners || [],
        };
        patch.to = {
          ...item.to,
          selector: toMeta?.selector || "",
          sourceHints: toMeta?.sourceHints || [],
          owners: toMeta?.owners || [],
        };
      }
      if (primaryEl) {
        const meta = await extractSourceHints(primaryEl, {
          timeoutMs: sourceMapTimeoutMs,
          sourceMapCache,
        });
        patch.selector = meta.selector;
        patch.outerHtml = meta.outerHtml;
        patch.computedStyle = meta.computedStyle;
        patch.sourceHints = meta.sourceHints;
        patch.owners = meta.owners;
      }
    } catch {
      // Hints are best effort; the mark and its note stand without them.
    }
    patchItem(item.id, patch);

    // Immediate per-step composited callout PNG snapshot including all
    // persistent annotations currently visible on this route.
    const enriched = items.find((it) => it.id === item.id) || item;
    const currentRouteAnnotations = items.some((it) => it.id === item.id)
      ? items.filter((it) => it.route === enriched.route)
      : [...items.filter((it) => it.route === enriched.route), enriched];
    let snapshot;
    if (baseShot) {
      try {
        const baseDataUrl = await baseShot;
        if (baseDataUrl) {
          snapshot = await compositeAnnotationsOnImage(baseDataUrl, enriched, {
            document: doc,
            allAnnotations: currentRouteAnnotations,
          });
        }
      } catch {
        snapshot = undefined;
      }
    }
    if (!snapshot) {
      snapshot = await captureViewportSnapshot(enriched, {
        document: doc,
        ignoreTag: HOST_TAG,
        allAnnotations: currentRouteAnnotations,
        timeoutMs: snapshotTimeoutMs,
      });
    }
    if (destroyed) {
      // The overlay closed while this mark's hints and image were gathered.
      // Its queue stays in storage and comes back on the next mount: an
      // overlay already open on that queue takes the results, otherwise
      // they go into the stored copy of this one mark.
      const latePatch = snapshot ? { ...patch, snapshot } : patch;
      const open = storageKey && liveOverlaysByStorageKey.get(storageKey);
      if (!open || !open(item.id, latePatch)) {
        patchStoredItem(item.id, latePatch);
      }
      return;
    }
    const live = patchItem(item.id, snapshot ? { snapshot } : {});
    if (!live) return;
    persistQueue();
    render();
    options.onItemsChange?.(items.slice());
  }

  captureLayer.addEventListener("pointerup", (e) => {
    if (!draft) return;
    const completed = draft;
    completed.curX = Math.round(e.clientX);
    completed.curY = Math.round(e.clientY);
    draft = null;
    if (
      completed.kind === "pin" &&
      (e.pointerType === "touch" || completed.pointerType === "touch") &&
      Math.hypot(
        completed.curX - completed.startX,
        completed.curY - completed.startY,
      ) > 12
    ) {
      clearDraftSvg();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.pointerType === "touch" || completed.pointerType === "touch") {
      compatSwallowUntil = Date.now() + COMPAT_SWALLOW_MS;
    }
    finalizeDraft(completed);
  });

  captureLayer.addEventListener("pointerleave", () => {
    if (!draft) clearHover();
  });

  // The capture layer sits over the page, so a wheel would only ever scroll
  // the document. Scroll the container under the pointer instead, so a page
  // whose content scrolls in an inner element scrolls in Annotate mode too.
  // Alt/Option+wheel steps the Pin outline to the parent (up) or back toward
  // the element under the pointer (down).
  captureLayer.addEventListener(
    "wheel",
    (e) => {
      if (mode !== "annotate" || !open || draft) return;
      const x = Math.round(e.clientX);
      const y = Math.round(e.clientY);
      if (e.altKey && tool === "pin") {
        e.preventDefault();
        if (!hover) updateHover(x, y);
        if (e.deltaY < 0) stepHover(1);
        else if (e.deltaY > 0) stepHover(-1);
        return;
      }
      const unit =
        e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? win.innerHeight || 800 : 1;
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;
      const scroller = scrollableAncestor(
        hitTestElement(x, y),
        dx,
        dy,
        win,
        doc,
      );
      if (!scroller) return; // the document scrolls natively
      e.preventDefault();
      scroller.scrollLeft += dx;
      scroller.scrollTop += dy;
    },
    { passive: false },
  );

  captureLayer.addEventListener("pointercancel", () => {
    draft = null;
    clearDraftSvg();
  });

  // The touch that completes a mark still produces compatibility mouse
  // events (mousedown, mouseup, click) after pointerup, because a Pin's
  // pointerdown is left uncancelled so the page can scroll. They would land
  // on the new marker under the finger or on the capture layer, and the
  // mousedown would move focus off the note field the pointerup just
  // focused. Cancelling touchend suppresses them; the capture-phase guard
  // below catches a browser that sends them anyway.
  const COMPAT_SWALLOW_MS = 800;
  let compatSwallowUntil = 0;
  function swallowingCompat() {
    if (!compatSwallowUntil) return false;
    if (Date.now() <= compatSwallowUntil) return true;
    compatSwallowUntil = 0;
    return false;
  }
  captureLayer.addEventListener("touchend", (e) => {
    if (!swallowingCompat()) return;
    if (e.cancelable) {
      e.preventDefault();
      compatSwallowUntil = 0;
    }
    // touchend is the moment iOS most reliably honours a focus() for the
    // keyboard; refocus if anything moved focus since pointerup.
    if (!popover.hidden && shadow.activeElement !== popInput) focusNote();
  });
  for (const type of ["mousedown", "mouseup", "click"]) {
    shadow.addEventListener(
      type,
      (e) => {
        if (!swallowingCompat()) return;
        const path =
          typeof e.composedPath === "function" ? e.composedPath() : [];
        if (path.includes(popover)) return;
        e.preventDefault();
        e.stopPropagation();
        if (type === "click") compatSwallowUntil = 0;
      },
      true,
    );
  }
  // A new touch is a new gesture: its own compatibility events go through.
  shadow.addEventListener(
    "pointerdown",
    () => {
      compatSwallowUntil = 0;
    },
    true,
  );

  // Draggable dock positioning + Pop-out outside the app window
  const posStorageKey = storageKey ? `${storageKey}:pos` : null;
  let dockPos = null;
  let pipWindow = null;
  let dockHidden = false;

  if (posStorageKey) {
    try {
      const savedPos = win.sessionStorage?.getItem(posStorageKey);
      if (savedPos) {
        const parsed = JSON.parse(savedPos);
        if (
          parsed &&
          typeof parsed.left === "number" &&
          typeof parsed.top === "number" &&
          Number.isFinite(parsed.left) &&
          Number.isFinite(parsed.top)
        ) {
          dockPos = { left: parsed.left, top: parsed.top };
        }
      }
    } catch {
      // ignore storage errors
    }
  }

  function applyDockPosition(nextPos, persist = false) {
    if (!nextPos || pipWindow) return;
    const vp = currentViewport(win, doc);
    const pad = 4;
    const rect = dock.getBoundingClientRect();
    const w = rect.width || 320;
    const h = rect.height || 44;
    const clampedLeft = Math.max(
      pad,
      Math.min(Math.round(nextPos.left), Math.max(pad, vp.width - w - pad)),
    );
    const clampedTop = Math.max(
      pad,
      Math.min(Math.round(nextPos.top), Math.max(pad, vp.height - h - pad)),
    );
    dockPos = { left: clampedLeft, top: clampedTop };
    dock.style.left = `${clampedLeft}px`;
    dock.style.top = `${clampedTop}px`;
    dock.style.right = "auto";
    dock.style.bottom = "auto";
    dock.style.alignItems =
      clampedLeft + w / 2 < vp.width / 2 ? "flex-start" : "flex-end";
    if (persist && posStorageKey) {
      try {
        win.sessionStorage?.setItem(posStorageKey, JSON.stringify(dockPos));
      } catch {
        // ignore storage errors
      }
    }
    publishInsets();
  }

  function dockBackFromPip() {
    if (!pipWindow) return;
    const oldPip = pipWindow;
    pipWindow = null;
    syncListeners();
    dock.classList.remove("dk-pip-dock");
    btnPopOut.textContent = "↗";
    btnPopOut.title = "Pop out toolbar outside app window";
    btnPopOut.setAttribute("aria-label", "Pop out toolbar");
    if (dock.parentNode !== root) {
      root.appendChild(dock);
    }
    if (dockPos) applyDockPosition(dockPos, false);
    // An open target menu came back with the dock: press-outside listens on
    // the host page again, and the menu sits over the bar again.
    syncMenuDocListeners();
    positionTargetMenu();
    try {
      if (!oldPip.closed) oldPip.close();
    } catch {
      // ignore
    }
  }

  async function togglePopOut(coords) {
    if (hasHostPopOut) {
      options.onPopOut({
        screenX: coords?.screenX,
        screenY: coords?.screenY,
      });
      return;
    }
    if (!canDocPip) return;
    if (pipWindow) {
      dockBackFromPip();
      return;
    }
    try {
      const barRect = bar.getBoundingClientRect();
      const dockRect = dock.getBoundingClientRect();
      const pip = await win.documentPictureInPicture.requestWindow({
        width: Math.max(460, Math.min(720, Math.ceil(barRect.width) + 24)),
        height: Math.max(88, Math.min(260, Math.ceil(dockRect.height) + 28)),
      });
      pipWindow = pip;
      pip.document.title = "CodePress Annotate";
      const pipStyle = pip.document.createElement("style");
      pipStyle.textContent = `html,body{margin:0;padding:8px;background:#09090b;color:#f4f4f5;font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;overflow:auto;}\n${OVERLAY_CSS}`;
      pip.document.head.appendChild(pipStyle);
      dock.classList.add("dk-pip-dock");
      dock.style.left = "";
      dock.style.top = "";
      dock.style.right = "";
      dock.style.bottom = "";
      pip.document.body.appendChild(dock);
      btnPopOut.textContent = "↙";
      btnPopOut.title = "Dock toolbar back inside app";
      btnPopOut.setAttribute("aria-label", "Dock toolbar back");
      pip.addEventListener("pagehide", () => {
        if (pipWindow === pip) dockBackFromPip();
      });
      syncListeners();
      syncMenuDocListeners();
      positionTargetMenu();
    } catch {
      // User cancelled or PiP unavailable; stay docked
    }
  }

  // Drag handler for .dk-bar (grip handle or any non-button area)
  let dockDrag = null;
  bar.addEventListener("pointerdown", (e) => {
    if (pipWindow || currentViewport(win, doc).width <= 640) return;
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const target = e.target;
    if (
      target &&
      target !== dragHandle &&
      typeof target.closest === "function" &&
      target.closest("button, a, input, textarea, select")
    ) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const rect = dock.getBoundingClientRect();
    dockDrag = {
      pointerId: e.pointerId,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
      detached: false,
    };
    bar.classList.add("dk-dragging");
    try {
      bar.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore synthetic events
    }
  });

  bar.addEventListener("pointermove", (e) => {
    if (!dockDrag) return;
    e.preventDefault();
    const vp = currentViewport(win, doc);
    const edgeMargin = 24;
    if (
      hasHostPopOut &&
      !dockDrag.detached &&
      (e.clientX < -edgeMargin ||
        e.clientY < -edgeMargin ||
        e.clientX > vp.width + edgeMargin ||
        e.clientY > vp.height + edgeMargin)
    ) {
      dockDrag.detached = true;
      bar.classList.remove("dk-dragging");
      try {
        bar.releasePointerCapture?.(dockDrag.pointerId);
      } catch {
        // ignore
      }
      dockDrag = null;
      options.onPopOut({ screenX: e.screenX, screenY: e.screenY });
      return;
    }
    applyDockPosition(
      {
        left: e.clientX - dockDrag.offsetX,
        top: e.clientY - dockDrag.offsetY,
      },
      false,
    );
  });

  const endDockDrag = (e) => {
    if (!dockDrag) return;
    const wasDetached = dockDrag.detached;
    dockDrag = null;
    bar.classList.remove("dk-dragging");
    try {
      if (e?.pointerId != null) bar.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
    if (!wasDetached && dockPos) {
      applyDockPosition(dockPos, true);
    }
  };
  bar.addEventListener("pointerup", endDockDrag);
  bar.addEventListener("pointercancel", endDockDrag);

  // Drag handler for .dk-popover via its header
  let popDrag = null;
  popHead.addEventListener("pointerdown", (e) => {
    if (currentViewport(win, doc).width <= 640) return;
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const target = e.target;
    if (
      target &&
      typeof target.closest === "function" &&
      target.closest("button")
    ) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const rect = popover.getBoundingClientRect();
    popDrag = {
      pointerId: e.pointerId,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
    };
    try {
      popHead.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
  });
  popHead.addEventListener("pointermove", (e) => {
    if (!popDrag) return;
    e.preventDefault();
    const vp = currentViewport(win, doc);
    const rect = popover.getBoundingClientRect();
    const w = rect.width || 264;
    const h = rect.height || 132;
    const pad = 4;
    const left = Math.max(
      pad,
      Math.min(Math.round(e.clientX - popDrag.offsetX), vp.width - w - pad),
    );
    const top = Math.max(
      pad,
      Math.min(Math.round(e.clientY - popDrag.offsetY), vp.height - h - pad),
    );
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
  });
  const endPopDrag = (e) => {
    if (!popDrag) return;
    popDrag = null;
    try {
      if (e?.pointerId != null) popHead.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
  };
  popHead.addEventListener("pointerup", endPopDrag);
  popHead.addEventListener("pointercancel", endPopDrag);

  function setDockHidden(nextHidden) {
    dockHidden = Boolean(nextHidden);
    dock.setAttribute("data-dk-dock-hidden", String(dockHidden));
    publishInsets();
  }

  function getStateSnapshot() {
    return {
      open,
      mode,
      tool,
      sending,
      count: items.length,
      toastText: toast.hidden
        ? ""
        : `${toastText.textContent || ""} ${toastLink.hidden ? "" : toastLink.textContent || ""}`.trim(),
      toastUrl: currentRunUrl(),
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
      ...(hasTargetMenu
        ? {
            menuOpen,
            ...(listedTargets
              ? { targets: listedTargets.map((t) => ({ ...t })) }
              : {}),
          }
        : {}),
      toastKind: toast.classList.contains("dk-toast-err")
        ? "error"
        : toast.classList.contains("dk-toast-ok")
          ? "ok"
          : toast.hidden
            ? ""
            : "pending",
    };
  }

  // Button handlers
  modeBanner.addEventListener("click", () => setMode("browse"));
  btnBrowse.addEventListener("click", () => setMode("browse"));
  btnAnnotate.addEventListener("click", () => setMode("annotate"));
  btnPopOut.addEventListener("click", (e) => {
    void togglePopOut({ screenX: e.screenX, screenY: e.screenY });
  });
  btnCollapse.addEventListener("click", () => setOpen(false));
  launcher.addEventListener("click", () => setOpen(true));
  popClose.addEventListener("click", closePopover);
  popCancel.addEventListener("click", saveActiveNote);
  popSave.addEventListener("click", saveActiveNote);
  toastDismiss.addEventListener("click", hideToast);
  btnSend.addEventListener("click", () => {
    void submitFix();
  });
  if (btnChevron) {
    btnChevron.addEventListener("click", () => {
      if (menuOpen) closeTargetMenu();
      else openTargets().catch(() => {});
    });
    menuFilter.addEventListener("input", () => onMenuFilterInput());
    menuFilter.addEventListener("keydown", onMenuKeydown);
    targetMenu.addEventListener("keydown", (event) => {
      // Escape anywhere in the menu (Browse mode has no document listener).
      if (event.key === "Escape" && menuOpen && !event.defaultPrevented) {
        event.preventDefault();
        closeTargetMenu({ refocus: true });
      }
    });
    // A press outside the menu and its ▾ closes the menu. On the page in
    // Annotate mode it only closes the menu, and makes no mark.
    shadow.addEventListener(
      "pointerdown",
      (event) => {
        if (!menuOpen) return;
        const path =
          typeof event.composedPath === "function" ? event.composedPath() : [];
        if (path.includes(targetMenu) || path.includes(btnChevron)) return;
        closeTargetMenu();
        if (path.includes(captureLayer)) {
          event.preventDefault();
          event.stopPropagation();
        }
      },
      true,
    );
  }
  btnCopy.addEventListener("click", () => {
    void copyPacket();
  });
  btnUndo.addEventListener("click", () => {
    undo();
  });
  btnRedo.addEventListener("click", () => {
    redo();
  });

  // Route & resize listeners (passive)
  const onRouteOrResize = () => {
    if (destroyed) return;
    renderCommittedShapes();
    renderMarkers();
    if (dockPos && !pipWindow) {
      applyDockPosition(dockPos, false);
    }
    if (!popover.hidden && activePopoverItemId) {
      clampPopover(lastPopoverAnchor.x, lastPopoverAnchor.y);
    }
    positionTargetMenu();
    publishInsets();
  };
  const onVisualViewportChange = () => {
    if (destroyed) return;
    if (!popover.hidden && activePopoverItemId) {
      clampPopover(lastPopoverAnchor.x, lastPopoverAnchor.y);
    }
  };
  win.addEventListener("popstate", onRouteOrResize);
  win.addEventListener("hashchange", onRouteOrResize);
  win.addEventListener("resize", onRouteOrResize);
  win.visualViewport?.addEventListener("resize", onVisualViewportChange, {
    passive: true,
  });
  win.visualViewport?.addEventListener("scroll", onVisualViewportChange, {
    passive: true,
  });

  // Optional parent postMessage bridge for mode control when running in an iframe
  let controlBridge = null;
  if (
    options.transport?.type === "postMessage" &&
    options.transport.targetOrigin &&
    options.transport.channelId
  ) {
    try {
      controlBridge = createPostMessageBridge({
        windowObj: win,
        targetWindow: options.transport.targetWindow ?? win.parent,
        targetOrigin: options.transport.targetOrigin,
        channelId: options.transport.channelId,
        onMessage(data) {
          if (data.type === DK_ANNOTATE_MSG.SET_MODE) {
            if (data.mode === "annotate" || data.mode === "browse") {
              setMode(data.mode);
            }
          }
        },
      });
      controlBridge.send(DK_ANNOTATE_MSG.READY, { route: currentRoute(win) });
    } catch {
      controlBridge = null;
    }
  }

  function setMode(nextMode) {
    const normalized = nextMode === "annotate" ? "annotate" : "browse";
    if (mode === normalized) {
      syncListeners();
      render();
      return;
    }
    mode = normalized;
    if (mode === "browse") {
      draft = null;
      clearDraftSvg();
      closePopover();
    }
    syncListeners();
    render();
    options.onModeChange?.(mode);
  }

  function setTool(nextTool) {
    if (
      nextTool === "pin" ||
      nextTool === "box" ||
      nextTool === "arrow" ||
      nextTool === "freehand"
    ) {
      tool = nextTool;
      render();
    }
  }

  function setOpen(nextOpen) {
    open = Boolean(nextOpen);
    if (!open) {
      draft = null;
      clearDraftSvg();
      closePopover();
    }
    syncListeners();
    render();
  }

  function removeItem(id) {
    const removed = items.find((it) => it.id === id);
    if (!removed) return;
    recordHistory(`removed ${describeItem(removed)}`);
    items = items
      .filter((it) => it.id !== id)
      .map((it, idx) => ({ ...it, index: idx + 1 }));
    if (activePopoverItemId === id) closePopover();
    persistQueue();
    render();
    options.onItemsChange?.(items.slice());
  }

  function clearItems() {
    if (items.length > 0) recordHistory("cleared all redlines");
    items = [];
    closePopover();
    persistQueue();
    render();
    options.onItemsChange?.([]);
  }

  function getPacket() {
    return sanitizeRedlinePacket({
      route: currentRoute(win),
      viewport: currentViewport(win, doc),
      theme: detectTheme(doc, win, options.theme),
      items,
    });
  }

  async function copyPacket() {
    const packet = getPacket();
    const res = await dispatchRedlinePacket(packet, { document: doc });
    showToast("ok", res.message || "Copied redline packet", undefined, {
      autoHide: true,
    });
    return res;
  }

  // --- Host target menu (listTargets / searchTargets) ---------------------

  function svgIcon(shapes) {
    const svg = doc.createElementNS(svgNs, "svg");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    for (const [tag, attrs] of shapes) {
      const el = doc.createElementNS(svgNs, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      svg.appendChild(el);
    }
    return svg;
  }

  // The rows the menu shows now, in order, each { target, local }.
  function visibleTargetRows() {
    const listed = listedTargets || [];
    const newRows = listed.filter((t) => t.kind === "new");
    if (menuLoad === "error" && newRows.length === 0) {
      // No list has ever arrived: a New row that sends like Send to Fix.
      newRows.push({ id: "", kind: "new", label: "New", fallback: true });
    }
    if (menuLoad !== "ready" && menuLoad !== "error")
      return { newRows, rest: [] };
    const rest =
      menuLoad === "error"
        ? []
        : listed.filter(
            (t) => t.kind !== "new" && annotateTargetMatches(t, menuQuery),
          );
    if (menuSearch.status === "done" && menuSearch.query === menuQuery.trim()) {
      const shown = new Set([...newRows, ...rest].map((t) => t.id));
      for (const t of menuSearch.results) {
        if (shown.has(t.id) || t.kind === "new") continue;
        shown.add(t.id);
        rest.push(t);
      }
    }
    return { newRows, rest };
  }

  function menuNote(kind, text, tone) {
    const note = doc.createElement("div");
    note.className = "dk-menu-note";
    note.setAttribute("data-note", kind);
    if (tone) note.setAttribute("data-tone", tone);
    note.setAttribute("role", "status");
    note.textContent = text;
    return note;
  }

  function menuRow(target, index) {
    const row = doc.createElement("button");
    row.type = "button";
    row.className = "dk-menu-item";
    row.id = `dk-target-${index}`;
    row.tabIndex = -1;
    row.setAttribute("role", "menuitem");
    row.setAttribute("data-kind", target.kind);
    row.setAttribute("data-target-id", target.id);
    row.setAttribute("data-active", String(index === menuActive));
    const icon = doc.createElement("span");
    icon.className = "dk-menu-icon";
    if (target.kind === "new") {
      const dot = doc.createElement("span");
      dot.className = "dk-menu-dot";
      icon.appendChild(dot);
    } else {
      icon.appendChild(
        svgIcon(
          target.kind === "project" ? LUCIDE_NETWORK : LUCIDE_MESSAGE_SQUARE,
        ),
      );
    }
    icon.setAttribute(
      "data-icon",
      target.kind === "new"
        ? "dot"
        : target.kind === "project"
          ? "network"
          : "message-square",
    );
    const name = doc.createElement("span");
    name.className = "dk-menu-name";
    name.textContent = target.label;
    name.title = target.label;
    if (target.detail) {
      const sub = doc.createElement("span");
      sub.className = "dk-menu-sub";
      sub.textContent = target.detail;
      name.appendChild(sub);
    }
    row.append(icon, name);
    if (target.badge) {
      const badge = doc.createElement("span");
      badge.className = "dk-menu-badge";
      badge.textContent = target.badge;
      row.appendChild(badge);
    }
    row.addEventListener("click", () => pickTargetRow(target));
    row.addEventListener("pointermove", () => {
      if (menuActive === index) return;
      menuActive = index;
      syncActiveRow();
    });
    return row;
  }

  function syncActiveRow() {
    if (!menuList) return;
    let activeId = "";
    for (const el of menuList.querySelectorAll(".dk-menu-item")) {
      const on = el.id === `dk-target-${menuActive}`;
      el.setAttribute("data-active", String(on));
      if (on) {
        activeId = el.id;
        el.scrollIntoView?.({ block: "nearest" });
      }
    }
    if (activeId) menuFilter.setAttribute("aria-activedescendant", activeId);
    else menuFilter.removeAttribute("aria-activedescendant");
  }

  function renderTargetMenu() {
    if (!targetMenu || !menuOpen) return;
    const n = items.length;
    menuTitle.textContent = `Send ${n} ${n === 1 ? "mark" : "marks"} to`;
    const { newRows, rest } = visibleTargetRows();
    menuRows = [...newRows, ...rest];
    if (menuActive >= menuRows.length) menuActive = menuRows.length - 1;
    const scrollTop = menuList.scrollTop;
    while (menuList.firstChild) menuList.removeChild(menuList.firstChild);
    let index = 0;
    for (const t of newRows) menuList.appendChild(menuRow(t, index++));
    if (newRows.length > 0) {
      const divider = doc.createElement("div");
      divider.className = "dk-menu-divider";
      divider.setAttribute("role", "separator");
      menuList.appendChild(divider);
    }
    const query = menuQuery.trim();
    if (menuLoad === "loading") {
      menuList.appendChild(menuNote("loading", "Loading…"));
    } else if (menuLoad === "error") {
      menuList.appendChild(
        menuNote("error", "Couldn't load your feed", "error"),
      );
    } else {
      for (const t of rest) menuList.appendChild(menuRow(t, index++));
      const searching =
        menuSearch.query === query &&
        (menuSearch.status === "pending" || menuSearch.status === "searching");
      if (menuSearch.status === "searching" && menuSearch.query === query) {
        menuList.appendChild(menuNote("searching", "Searching…"));
      } else if (menuSearch.status === "error" && menuSearch.query === query) {
        menuList.appendChild(
          menuNote(
            "search-error",
            "Couldn't search; showing loaded matches",
            "error",
          ),
        );
      }
      if (rest.length === 0 && !searching) {
        menuList.appendChild(
          query
            ? menuNote("no-match", `No chats or projects match “${query}”`)
            : menuNote("empty", "No chats or projects in your feed"),
        );
      }
    }
    menuList.scrollTop = scrollTop;
    syncActiveRow();
    positionTargetMenu();
  }

  function positionTargetMenu() {
    if (!targetMenu || !menuOpen) return;
    const st = targetMenu.style;
    if (pipWindow) {
      st.left = st.top = st.bottom = st.width = st.maxHeight = "";
      return;
    }
    const vp = currentViewport(win, doc);
    const pad = 8;
    const gap = 6;
    const barRect = bar.getBoundingClientRect();
    const dockRect = dock.getBoundingClientRect();
    const width = Math.max(0, Math.min(TARGET_MENU_WIDTH, vp.width - pad * 2));
    const spaceAbove = barRect.top - gap - pad;
    const spaceBelow = vp.height - barRect.bottom - gap - pad;
    const above =
      spaceAbove >= TARGET_MENU_MAX_HEIGHT || spaceAbove >= spaceBelow;
    const room = Math.max(0, above ? spaceAbove : spaceBelow);
    st.width = `${Math.round(width)}px`;
    st.maxHeight = `${Math.floor(Math.min(TARGET_MENU_MAX_HEIGHT, room))}px`;
    if (above) {
      st.top = "auto";
      st.bottom = `${Math.round(dockRect.bottom - barRect.top + gap)}px`;
    } else {
      st.bottom = "auto";
      st.top = `${Math.round(barRect.bottom - dockRect.top + gap)}px`;
    }
    // Right edges meet the bar's (a dock dragged to the left keeps the
    // menu's left edge on the bar's), always inside the viewport.
    const alignLeft =
      dockPos && barRect.left + barRect.width / 2 < vp.width / 2;
    const desired = alignLeft ? barRect.left : barRect.right - width;
    const left = Math.max(pad, Math.min(desired, vp.width - pad - width));
    st.left = `${Math.round(left - dockRect.left)}px`;
  }

  function onMenuOutsidePointer(event) {
    if (!menuOpen) return;
    const path =
      typeof event.composedPath === "function" ? event.composedPath() : [];
    // Presses inside the closed shadow root are handled by its own listener.
    if (path.includes(host)) return;
    if (path.includes(targetMenu) || path.includes(btnChevron)) return;
    closeTargetMenu();
  }

  function syncMenuDocListeners() {
    const want = [];
    if (menuOpen && !destroyed) {
      want.push(doc);
      const owner = dock.ownerDocument;
      if (owner && owner !== doc) want.push(owner);
    }
    for (const d of menuDocs) {
      if (!want.includes(d)) {
        d.removeEventListener("pointerdown", onMenuOutsidePointer, true);
      }
    }
    for (const d of want) {
      if (!menuDocs.includes(d)) {
        d.addEventListener("pointerdown", onMenuOutsidePointer, true);
      }
    }
    menuDocs = want;
  }

  function cancelTargetSearch() {
    if (menuSearchTimer !== null) win.clearTimeout(menuSearchTimer);
    menuSearchTimer = null;
    if (menuSearchAbort) {
      try {
        menuSearchAbort.abort();
      } catch {
        // ignore
      }
    }
    menuSearchAbort = null;
    menuSearchSeq += 1;
  }

  /**
   * Open the target menu and list targets afresh (listTargets is called on
   * every open). Resolves with the listed targets; rejects when listTargets
   * fails (the menu then shows its error row and keeps New).
   */
  async function openTargets() {
    if (!hasTargetMenu || destroyed) return [];
    const wasOpen = menuOpen;
    menuOpen = true;
    if (!wasOpen) {
      menuQuery = "";
      menuFilter.value = "";
      menuActive = -1;
      cancelTargetSearch();
      menuSearch = { status: "idle", query: "", results: [] };
      menuList.scrollTop = 0;
    }
    menuLoad = "loading";
    targetMenu.hidden = false;
    btnChevron.setAttribute("aria-expanded", "true");
    syncMenuDocListeners();
    renderTargetMenu();
    if (!wasOpen) {
      try {
        menuFilter.focus({ preventScroll: true });
      } catch {
        menuFilter.focus();
      }
    }
    render();
    const seq = ++menuListSeq;
    let listed;
    try {
      listed = normalizeAnnotateTargets(await options.listTargets());
    } catch (err) {
      if (seq === menuListSeq && !destroyed) {
        menuLoad = "error";
        menuActive = -1;
        renderTargetMenu();
        render();
      }
      throw err;
    }
    if (seq === menuListSeq && !destroyed) {
      listedTargets = [
        ...listed.filter((t) => t.kind === "new"),
        ...listed.filter((t) => t.kind !== "new"),
      ];
      menuLoad = "ready";
      if (menuOpen) renderTargetMenu();
      render();
    }
    return listed;
  }

  function closeTargetMenu({ refocus = false } = {}) {
    if (!targetMenu || !menuOpen) return;
    menuOpen = false;
    menuListSeq += 1;
    cancelTargetSearch();
    menuSearch = { status: "idle", query: "", results: [] };
    if (menuLoad === "loading") menuLoad = "ready";
    const focused = shadow.activeElement || dock.ownerDocument?.activeElement;
    targetMenu.hidden = true;
    btnChevron.setAttribute("aria-expanded", "false");
    syncMenuDocListeners();
    if (refocus) {
      try {
        btnChevron.focus({ preventScroll: true });
      } catch {
        btnChevron.focus();
      }
    } else if (focused && targetMenu.contains(focused)) {
      focused.blur?.();
    }
    if (!destroyed) render();
  }

  function onMenuFilterInput() {
    menuQuery = menuFilter.value;
    menuActive = -1;
    cancelTargetSearch();
    const query = menuQuery.trim();
    if (
      hasTargetSearch &&
      menuLoad === "ready" &&
      query.length >= TARGET_SEARCH_MIN_CHARS
    ) {
      const seq = menuSearchSeq;
      menuSearch = { status: "pending", query, results: [] };
      menuSearchTimer = win.setTimeout(() => {
        menuSearchTimer = null;
        if (seq !== menuSearchSeq || !menuOpen) return;
        const controller =
          typeof win.AbortController === "function"
            ? new win.AbortController()
            : new AbortController();
        menuSearchAbort = controller;
        menuSearch = { status: "searching", query, results: [] };
        renderTargetMenu();
        let request;
        try {
          request = Promise.resolve(
            options.searchTargets(query, { signal: controller.signal }),
          );
        } catch (err) {
          request = Promise.reject(err);
        }
        request.then(
          (results) => {
            if (seq !== menuSearchSeq || !menuOpen) return;
            menuSearchAbort = null;
            menuSearch = {
              status: "done",
              query,
              results: normalizeAnnotateTargets(results),
            };
            renderTargetMenu();
          },
          () => {
            if (seq !== menuSearchSeq || !menuOpen) return;
            menuSearchAbort = null;
            menuSearch = { status: "error", query, results: [] };
            renderTargetMenu();
          },
        );
      }, TARGET_SEARCH_DEBOUNCE_MS);
    } else {
      menuSearch = { status: "idle", query: "", results: [] };
    }
    renderTargetMenu();
  }

  function onMenuKeydown(event) {
    if (!menuOpen || event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (menuRows.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      menuActive =
        menuActive < 0
          ? step > 0
            ? 0
            : menuRows.length - 1
          : (menuActive + step + menuRows.length) % menuRows.length;
      syncActiveRow();
    } else if (event.key === "Enter") {
      event.preventDefault();
      const target = menuRows[menuActive];
      if (target) pickTargetRow(target);
    }
  }

  function pickTargetRow(target) {
    if (!menuOpen || sending) return;
    closeTargetMenu();
    const run = target.fallback
      ? submitFix()
      : submitFix({ target: { ...target } });
    // The toast reports a failure; the marks stay for another try.
    run.catch(() => {});
  }

  /**
   * Send to a target the menu listed (by id), as picking its row does. A
   * popped-out toolbar calls this to mirror the menu.
   */
  function submitTo(targetId) {
    if (!hasTargetMenu) return Promise.resolve(null);
    const id = String(targetId ?? "");
    const pool = [...(listedTargets || []), ...menuSearch.results];
    const target = pool.find((t) => t.id === id);
    if (!target) {
      return Promise.reject(new Error(`No target with id "${id}"`));
    }
    if (menuOpen) closeTargetMenu();
    return submitFix({ target: { ...target } });
  }

  async function submitFix(submitMeta) {
    if (sending || items.length === 0) return null;
    if (!popover.hidden) saveActiveNote();

    sending = true;
    // The toast is set before render(), which publishes the state a
    // popped-out toolbar draws from, so it sees this send's toast.
    showToast("pending", "Sending…");
    render();

    // A mark made just before Send still gets its snapshot in the packet.
    // A mark made while waiting adds its own enrichment; wait for it too.
    while (pendingEnrichments.size > 0) {
      await Promise.allSettled(Array.from(pendingEnrichments));
    }
    if (destroyed) {
      sending = false;
      return null;
    }

    const packet = getPacket();
    try {
      const res = await dispatchRedlinePacket(packet, {
        onSubmit: options.onSubmit,
        transport: options.transport,
        document: doc,
        ...(submitMeta ? { submitMeta } : {}),
      });
      sending = false;
      clearItems();
      // Sent redlines are never re-queued: a successful send ends history.
      resetHistory();
      const label = res.runUrl
        ? `${res.message || "Fix started"} ·`
        : res.message || "Fix started";
      showToast("ok", label, res.runUrl);
      render();
      return res;
    } catch (err) {
      sending = false;
      showToast("error", err?.message || "Send to Fix failed");
      render();
      throw err;
    }
  }

  function getUiBounds() {
    const out = [];
    const nodes = [
      modeBanner,
      bar,
      chipsWrap,
      toast,
      popover,
      launcher,
      ...(targetMenu ? [targetMenu] : []),
      ...Array.from(markersLayer.children),
    ];
    for (const el of nodes) {
      if (!el || el.hidden) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      out.push({
        name: el.className || el.tagName,
        left: Math.round(r.left * 100) / 100,
        top: Math.round(r.top * 100) / 100,
        right: Math.round(r.right * 100) / 100,
        bottom: Math.round(r.bottom * 100) / 100,
        width: Math.round(r.width * 100) / 100,
        height: Math.round(r.height * 100) / 100,
      });
    }
    return out;
  }

  function getControlRect(name) {
    const el = controls[name];
    if (!el || el.hidden) return null;
    const r = el.getBoundingClientRect();
    return {
      x: r.left,
      y: r.top,
      width: r.width,
      height: r.height,
      centerX: r.left + r.width / 2,
      centerY: r.top + r.height / 2,
    };
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (
      storageKey &&
      liveOverlaysByStorageKey.get(storageKey) === applyLatePatch
    ) {
      liveOverlaysByStorageKey.delete(storageKey);
    }
    if (menuOpen) closeTargetMenu();
    dockBackFromPip();
    syncListeners();
    controlBridge?.destroy();
    win.removeEventListener("popstate", onRouteOrResize);
    win.removeEventListener("hashchange", onRouteOrResize);
    win.removeEventListener("resize", onRouteOrResize);
    win.visualViewport?.removeEventListener("resize", onVisualViewportChange);
    win.visualViewport?.removeEventListener("scroll", onVisualViewportChange);
    insetObserver?.disconnect();
    undodgeDock();
    if (scrollFrame !== null) {
      win.cancelAnimationFrame?.(scrollFrame);
      win.clearTimeout(scrollFrame);
      scrollFrame = null;
    }
    if (toastTimer !== null) win.clearTimeout(toastTimer);
    toastTimer = null;
    host.remove();
    publishedInsets = "live";
    publishInsets();
  }

  container.appendChild(host);
  insetObserver?.observe(dock);
  insetObserver?.observe(bar);
  insetObserver?.observe(chipsWrap);
  insetObserver?.observe(modeBanner);
  syncListeners();
  render();
  if (dockPos) {
    applyDockPosition(dockPos, false);
  }

  return {
    host,
    getMode: () => mode,
    setMode,
    getTool: () => tool,
    setTool,
    isOpen: () => open,
    setOpen,
    setDockHidden,
    getState: getStateSnapshot,
    getDockRect: () => {
      const r = dock.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    },
    getItems: () => items.slice(),
    removeItem,
    undo,
    redo,
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    openRun,
    clearItems,
    getPacket,
    submitFix: () => submitFix(),
    ...(hasTargetMenu
      ? {
          openTargets,
          closeTargets: () => closeTargetMenu(),
          submitTo,
        }
      : {}),
    copyPacket,
    getUiBounds,
    getControlRect,
    getCommittedShapeCount: () => committedSvgGroup.childNodes.length,
    getHoverTarget: () =>
      hover && !hoverBox.hidden
        ? { element: hover.el, label: hoverLabel.textContent || "" }
        : null,
    isDockDodged: () => dockDodge !== null,
    getToastText: () =>
      toast.hidden
        ? ""
        : `${toastText.textContent || ""} ${toastLink.hidden ? "" : toastLink.textContent || ""}`.trim(),
    getToastHref: currentRunUrl,
    destroy,
  };
}
