/**
 * The local canvas viewer (`design-kit canvas`): the bar, the toolbar and the
 * plan canvas with every page of the folder on it.
 *
 * Every page is drawn in an `<iframe sandbox="allow-scripts">` (no
 * `allow-same-origin`), from its document as `srcdoc` with the canvas's
 * bridge, as CodePress draws its pages: a page's script runs with an opaque
 * origin and cannot reach this page's DOM, storage or the server's writes. A
 * URL page is framed when its site allows it (the CLI asked it), and is
 * otherwise a card that opens the link in a new tab.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import {
  PlanCanvas,
  usePlanCanvasView,
  type PlanCanvasMove,
  type PlanCanvasPage,
} from "../src/PlanCanvas.tsx";
import { PlanSkeleton } from "../src/parts.tsx";
import { injectPlanBridge } from "../src/planBridge.ts";
import { planPagePaper } from "../src/shadowTwin.ts";
import { CanvasBar } from "./Bar.tsx";
import {
  addFile,
  addLink,
  savePageMove,
  useViewerState,
  usePageDocs,
  type DocLoad,
} from "./data.ts";
import {
  CheckIcon,
  ExternalLinkIcon,
  GlobeIcon,
  LinkIcon,
  MaximizeIcon,
  XIcon,
} from "./icons.tsx";
import {
  addressFor,
  nodeUrl,
  updatedLabel,
  type ViewerConfig,
  type ViewerPage,
} from "./model.ts";
import { CanvasToolbar } from "./Toolbar.tsx";

/** What a link page's frame (another site, its scheme unknown) is drawn on;
 *  a page of ours takes its own (`planPagePaper`, #30289). */
const SITE_PAPER: CSSProperties = planPagePaper(null);

/** How long a notice stays. */
const NOTICE_MS = 4_000;
const COPY_FEEDBACK_MS = 1_600;

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** claude.ai and its published-artifact hosts. */
function isClaudeArtifactHost(url: string): boolean {
  const host = hostOf(url).toLowerCase();
  return /(^|\.)claude\.(ai|site)$/.test(host);
}

/** Whether a URL page is drawn in a frame: its site said it may be, and it
 *  is not this canvas's own origin (a page there could reach the viewer). */
export function frameable(page: ViewerPage, origin: string): boolean {
  if (page.kind !== "link" || !page.url || page.frame !== "allowed")
    return false;
  try {
    const url = new URL(page.url);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.origin !== origin
    );
  } catch {
    return false;
  }
}

/** Why a URL page is a card, as its card says it. */
function linkCardWhy(page: ViewerPage): string | null {
  if (page.frame === "refused") return "This site doesn't allow framing.";
  if (page.frame === "unknown")
    return "Couldn't reach this site to show it here.";
  return null;
}

function LinkCard({
  page,
  style,
  className = "",
}: {
  page: ViewerPage;
  style?: CSSProperties;
  className?: string;
}) {
  const why = linkCardWhy(page);
  const claude = page.url ? isClaudeArtifactHost(page.url) : false;
  return (
    <div
      style={style}
      className={`cpv-link-card ${className}`}
      data-testid="canvas-link-card"
      data-frame={page.frame}
    >
      <span className="cpv-link-card-icon">
        <GlobeIcon />
      </span>
      <p className="cpv-link-card-title">{page.title}</p>
      {page.url ? <p className="cpv-muted">{hostOf(page.url)}</p> : null}
      {why ? (
        <p
          className="cpv-link-card-hint"
          title={page.frameReason}
          data-testid="canvas-link-why"
        >
          {why}
        </p>
      ) : null}
      {claude && page.frame !== "allowed" ? (
        <p className="cpv-link-card-hint" data-testid="canvas-link-claude-hint">
          To see a Claude artifact here, save its code as a .jsx file in the
          folder, or paste it with + Add → Paste code.
        </p>
      ) : null}
      {page.url ? (
        <a
          href={page.url}
          target="_blank"
          rel="noopener noreferrer"
          className="cpv-button cpv-button--small"
          data-testid="canvas-link-open"
        >
          <ExternalLinkIcon />
          Open in browser
        </a>
      ) : null}
    </div>
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function CopyPageLink({ url, title }: { url: string; title: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), COPY_FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [state]);
  const words =
    state === "copied"
      ? "Link copied"
      : state === "failed"
        ? "Couldn't copy"
        : "Copy link";
  return (
    <button
      type="button"
      className="cpv-icon-button"
      data-state={state}
      data-testid="canvas-copy-link"
      aria-label={state === "idle" ? `Copy link to ${title}` : words}
      title={state === "idle" ? `Copy link to ${title}` : words}
      onClick={() =>
        void copyText(url).then((ok) => setState(ok ? "copied" : "failed"))
      }
    >
      {state === "copied" ? <CheckIcon className="cpv-icon" /> : <LinkIcon />}
    </button>
  );
}

/** One page alone, over the canvas: Open on its label. */
export function PageAlone({
  page,
  doc,
  onClose,
  onRetry,
}: {
  page: ViewerPage;
  doc: DocLoad | undefined;
  onClose: () => void;
  onRetry: () => void;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div
      className="cpv-alone"
      role="dialog"
      aria-modal="true"
      aria-label={page.title}
      data-testid="canvas-page-alone"
    >
      <div className="cpv-toolbar">
        <h2 className="cpv-title cpv-title--keep">{page.title}</h2>
        <span className="cpv-spacer" />
        <button
          ref={closeButton}
          type="button"
          className="cpv-action"
          onClick={onClose}
          data-testid="canvas-page-alone-close"
          autoFocus
        >
          <XIcon />
          Close
        </button>
      </div>
      {doc?.status === "ready" ? (
        <iframe
          title={page.title}
          sandbox="allow-scripts"
          srcDoc={doc.html}
          referrerPolicy="no-referrer"
          style={doc.paper}
          className="cpv-alone-frame"
          data-testid="canvas-page-alone-frame"
        />
      ) : doc?.status === "error" ? (
        <div
          className="cpv-empty"
          role="alert"
          data-testid="canvas-page-alone-error"
        >
          <p className="cpv-panel-title">Couldn't load {page.title}</p>
          {doc.reason ? (
            <p className="cpv-muted cpv-page-error-reason">{doc.reason}</p>
          ) : null}
          <button
            type="button"
            className="cpv-button cpv-button--primary"
            onClick={() => {
              // This button goes while the page loads; focus stays in the dialog.
              closeButton.current?.focus();
              onRetry();
            }}
          >
            Try again
          </button>
        </div>
      ) : (
        <div className="cpv-alone-frame cpv-center">
          <PlanSkeleton />
        </div>
      )}
    </div>
  );
}

/** The `?node=` page this canvas was opened at, read once. */
function initialNode(): string | null {
  try {
    return new URL(window.location.href).searchParams.get("node") || null;
  } catch {
    return null;
  }
}

/** A notice's tone: `error` when something failed, `warning` when it went
 *  through with a caveat (a move held, not saved). */
type NoticeTone = "error" | "warning";

export function App({ config }: { config: ViewerConfig }) {
  const { state, connection, loaded, share } = useViewerState(config);
  const view = usePlanCanvasView();
  const { setLinked, focusPage, focuser, focused, linked } = view;
  // `?node=`: the page this canvas was opened at (see below).
  const [opened] = useState(initialNode);
  // #30018: the page with the most of it in view; with the page opened
  // alone, the page shown and the `?node=` page, read before the rest.
  const [inView, setInView] = useState<string | null>(null);
  const [alone, setAlone] = useState<string | null>(null);
  // The `?node=` page leads until the canvas has marked it (then `linked`
  // carries it, until another page is clicked).
  const openedPending = useRef(true);
  if (linked) openedPending.current = false;
  const { docs, retry } = usePageDocs(config, state.pages, [
    alone,
    focused,
    linked,
    openedPending.current ? opened : null,
    inView,
  ]);
  const [notices, setNotices] = useState<
    { id: number; text: string; tone?: NoticeTone }[]
  >([]);
  const [dismissedWarnings, setDismissedWarnings] = useState<string[]>([]);
  const [dropping, setDropping] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // Moves shown before the server has said them back.
  const [moved, setMoved] = useState<Record<string, { x: number; y: number }>>(
    {},
  );

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    document.title = `${state.title} · canvas`;
  }, [state.title]);

  const notify = useCallback((text: string, tone?: NoticeTone) => {
    const id = Math.random();
    setNotices((held) => [...held.slice(-2), { id, text, tone }]);
    setTimeout(
      () => setNotices((held) => held.filter((each) => each.id !== id)),
      NOTICE_MS,
    );
  }, []);

  // A placement the server now says is no longer held here.
  useEffect(() => {
    setMoved((held) => {
      const next = { ...held };
      let changed = false;
      for (const page of state.pages) {
        const at = next[page.key];
        if (
          at &&
          page.placement &&
          Math.abs(page.placement.x - at.x) < 1 &&
          Math.abs(page.placement.y - at.y) < 1
        ) {
          delete next[page.key];
          changed = true;
        }
      }
      return changed ? next : held;
    });
  }, [state.pages]);

  // `?node=`: the page this canvas was opened at, shown and marked Linked
  // once it is laid out; a key no page has opens at Fit with a notice.
  const pendingFocus = useRef<string | null>(opened);
  const [missingShown, setMissingShown] = useState(false);
  useEffect(() => {
    const id = pendingFocus.current;
    if (!id || !loaded) return;
    if (!state.pages.some((page) => page.key === id)) {
      pendingFocus.current = null;
      if (state.pages.length) setMissingShown(true);
      return;
    }
    setLinked?.(id);
    if (!view.view.fit) {
      pendingFocus.current = null;
      return;
    }
    if (!focuser?.current?.(id)) return;
    pendingFocus.current = null;
    focusPage?.(id);
  });
  // The address names the page shown by the Pages menu, and no page at Fit.
  const reported = useRef<string | null>(opened);
  const report = useCallback((key: string | null) => {
    if (reported.current === key) return;
    reported.current = key;
    try {
      window.history.replaceState(
        null,
        "",
        addressFor(window.location.href, key),
      );
    } catch {
      // A file:// page may refuse; the canvas works the same.
    }
  }, []);
  const linkedRef = useRef(linked);
  linkedRef.current = linked;
  useEffect(() => {
    if (!focused) return;
    if (linkedRef.current && linkedRef.current !== focused) setLinked?.(null);
    report(focused);
  }, [focused, setLinked, report]);
  const fitting = view.view.fit;
  const wasFitting = useRef(fitting);
  useEffect(() => {
    if (fitting && !wasFitting.current) report(null);
    wasFitting.current = fitting;
  }, [fitting, report]);
  const onPressPage = useCallback(
    (key: string | null) => {
      if (key !== reported.current) report(null);
    },
    [report],
  );

  const live = config.mode === "live";
  const onMovePage = useCallback(
    async (key: string, move: PlanCanvasMove) => {
      setMoved((held) => {
        const next = { ...held, [key]: move.placement };
        for (const each of move.carried) next[each.id] = each.placement;
        return next;
      });
      const outcome = await savePageMove(config, key, move);
      if (outcome === "unreadable")
        notify(
          "canvas.json can't be read right now; this move is saved once it can.",
          "warning",
        );
      if (outcome === "unsupported")
        notify(
          "canvas.json is from a newer design-kit, so this move is kept only until the canvas stops.",
          "warning",
        );
      const ok = outcome !== "failed";
      if (!ok) {
        setMoved((held) => {
          const next = { ...held };
          delete next[key];
          for (const each of move.carried) delete next[each.id];
          return next;
        });
        notify("Couldn't save that move to canvas.json.", "error");
      }
      return ok;
    },
    [config, notify],
  );

  const onFiles = useCallback(
    (files: File[]) => {
      for (const file of files)
        void addFile(config, file).then((result) =>
          result.error
            ? notify(`${file.name}: ${result.error}`, "error")
            : notify(`Added ${result.name}`),
        );
    },
    [config, notify],
  );
  const onPasteCode = useCallback(
    async (name: string, text: string) => {
      const result = await addFile(
        config,
        new File([text], name, { type: "text/plain" }),
      );
      if (result.error) notify(result.error, "error");
      else notify(`Added ${result.name}`);
      return !result.error;
    },
    [config, notify],
  );
  const onLink = useCallback(
    async (url: string) => {
      const result = await addLink(config, url.trim());
      if (result.error) notify(result.error, "error");
      else notify(`Added ${result.name}`);
      return !result.error;
    },
    [config, notify],
  );

  // Files dropped anywhere on the viewer are added to the folder; a URL
  // pasted anywhere but a text field becomes a link page.
  const canAdd = live && config.canAdd;
  useEffect(() => {
    if (!canAdd) return;
    let depth = 0;
    const hasFiles = (event: DragEvent) =>
      [...(event.dataTransfer?.types ?? [])].includes("Files");
    const onEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth += 1;
      setDropping(true);
    };
    const onLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDropping(false);
    };
    const onOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    };
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDropping(false);
      const files = [...(event.dataTransfer?.files ?? [])];
      if (files.length) onFiles(files);
    };
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable]")) return;
      const text = event.clipboardData?.getData("text/plain")?.trim() ?? "";
      if (/^https?:\/\/\S+$/i.test(text)) {
        event.preventDefault();
        void onLink(text);
      } else if (event.clipboardData?.files.length) {
        event.preventDefault();
        onFiles([...event.clipboardData.files]);
      }
    };
    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("dragover", onOver);
    window.addEventListener("drop", onDrop);
    document.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("drop", onDrop);
      document.removeEventListener("paste", onPaste);
    };
  }, [canAdd, onFiles, onLink]);

  const pages: PlanCanvasPage[] = useMemo(
    () =>
      state.pages.map((page) => {
        const doc = docs[page.key];
        const ready = doc?.status === "ready" ? doc : null;
        const meta = [
          page.kind === "link" ? hostOf(page.url ?? "") : null,
          updatedLabel(page.updatedAt, now),
        ]
          .filter(Boolean)
          .join(" · ");
        const framed = frameable(page, window.location.origin);
        const linkState = framed ? "framed" : (page.frame ?? "card");
        return {
          key: `${page.key}|${page.kind === "link" ? `link-${linkState}` : "doc"}`,
          id: page.key,
          title: page.title,
          meta: meta || null,
          placement: moved[page.key] ?? page.placement,
          viewport: page.viewport,
          loading: page.kind !== "link" && (!doc || doc.status === "loading"),
          // #30016, #30712: a page read is drawn as its Static Twin whenever
          // it is not in the live pool, so a folder of 50 pages holds a few
          // frames. A page still loading stays in the twin engine
          // (`loading: true`), while a link or failed page has no frame of
          // ours: drawn as before, so its card takes the pointer.
          // Its twin is drawn on its frame's paper (#30289).
          ...(page.kind !== "link" && ready
            ? { html: ready.html, paper: ready.paper }
            : {}),
          // In the order of the Designs tab's toolbar: Open, then Copy link.
          actions: (
            <>
              {page.kind === "link" && page.url ? (
                <a
                  href={page.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="cpv-icon-button"
                  aria-label={`Open ${page.title}`}
                  title={`Open ${page.title}`}
                  data-testid="canvas-open-page"
                >
                  <MaximizeIcon />
                </a>
              ) : (
                <button
                  type="button"
                  className="cpv-icon-button"
                  aria-label={`Open ${page.title}`}
                  title={`Open ${page.title}`}
                  data-testid="canvas-open-page"
                  onClick={() => setAlone(page.key)}
                >
                  <MaximizeIcon />
                </button>
              )}
              <CopyPageLink
                url={nodeUrl(window.location.href, page.key)}
                title={page.title}
              />
            </>
          ),
          render: (frame) => {
            if (page.kind === "link" && framed)
              return (
                <iframe
                  ref={frame.ref}
                  style={{ ...frame.style, ...frame.reveal, ...SITE_PAPER }}
                  onLoad={frame.onLoad}
                  title={page.title}
                  src={page.url}
                  // Its own origin, never this one (`frameable`): its
                  // scripts, forms and links work as on the site.
                  sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
                  referrerPolicy="no-referrer"
                  className="cpv-site-frame"
                  data-testid="canvas-site-frame"
                  data-key={page.key}
                />
              );
            // Refused, unreachable, or still being asked: a card, so a site
            // that is slow to answer is never a blank frame.
            if (page.kind === "link")
              return <LinkCard page={page} style={frame.style} />;
            if (ready)
              return (
                <iframe
                  key={ready.version}
                  ref={frame.ref}
                  style={{
                    ...frame.style,
                    ...frame.reveal,
                    ...ready.paper,
                  }}
                  onLoad={frame.onLoad}
                  title={page.title}
                  sandbox="allow-scripts"
                  srcDoc={injectPlanBridge(ready.html)}
                  referrerPolicy="no-referrer"
                  data-testid="canvas-frame"
                  data-key={page.key}
                />
              );
            return (
              <div
                style={frame.style}
                className="cpv-page-wait"
                data-testid={
                  doc?.status === "error"
                    ? "canvas-page-error"
                    : "canvas-page-loading"
                }
              >
                {doc?.status === "error" ? (
                  <div className="cpv-page-error">
                    <p>Couldn't load {page.title}</p>
                    <button
                      type="button"
                      className="cpv-button cpv-button--small"
                      onClick={() => retry(page)}
                    >
                      Try again
                    </button>
                  </div>
                ) : (
                  <PlanSkeleton />
                )}
              </div>
            );
          },
        };
      }),
    [state.pages, docs, moved, now, retry],
  );

  const warnings = state.warnings.filter(
    (warning) => !dismissedWarnings.includes(warning),
  );
  const alonePage = alone
    ? state.pages.find((page) => page.key === alone)
    : undefined;

  return (
    <div className="cpv-app" data-mode={config.mode}>
      <CanvasBar
        config={config}
        state={state}
        connection={connection}
        share={share}
        onFiles={onFiles}
        onLink={onLink}
        onPasteCode={onPasteCode}
      />
      <CanvasToolbar title={state.title} canvas={view} pages={state.pages} />
      {/* Lasting warnings sit in the page's flow, above the canvas, so the
          canvas starts below them (and Fit fits what is left): they never
          cover a page. */}
      {warnings.length ? (
        <div className="cpv-banners" data-testid="canvas-banners">
          {warnings.map((warning) => (
            <div
              key={warning}
              className="cpv-banner"
              role="status"
              data-testid="canvas-warning"
            >
              <span>{warning}</span>
              <button
                type="button"
                className="cpv-icon-button"
                aria-label="Dismiss"
                title="Dismiss"
                onClick={() =>
                  setDismissedWarnings((held) => [...held, warning])
                }
              >
                <XIcon />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <main className="cpv-stage">
        {loaded && state.pages.length === 0 ? (
          <div className="cpv-empty" data-testid="canvas-empty">
            <p className="cpv-panel-title">No pages yet</p>
            <p className="cpv-muted">
              {canAdd
                ? "Drop .html, .jsx, .svg, .md or image files here, paste a URL or code with + Add, or save files into the folder."
                : "This canvas has no pages."}
            </p>
          </div>
        ) : (
          <PlanCanvas
            view={view}
            pages={pages}
            onMovePage={live ? onMovePage : undefined}
            onPressPage={onPressPage}
            onPageInView={setInView}
          />
        )}
        <div className="cpv-notices" aria-live="polite">
          {missingShown ? (
            <div
              className="cpv-notice"
              role="status"
              data-testid="canvas-link-missing"
            >
              <span>That linked page is no longer on this canvas</span>
              <button
                type="button"
                className="cpv-icon-button"
                aria-label="Dismiss"
                title="Dismiss"
                onClick={() => setMissingShown(false)}
              >
                <XIcon />
              </button>
            </div>
          ) : null}
          {notices.map((notice) => (
            <div
              key={notice.id}
              className={`cpv-notice${notice.tone ? ` cpv-notice--${notice.tone}` : ""}`}
              role="status"
              data-testid="canvas-notice"
            >
              <span>{notice.text}</span>
            </div>
          ))}
        </div>
        {dropping ? (
          <div className="cpv-drop" data-testid="canvas-drop">
            <p>Drop to add to {state.roots[0] ?? "the folder"}</p>
          </div>
        ) : null}
      </main>
      {alonePage && alonePage.kind !== "link" ? (
        <PageAlone
          page={alonePage}
          doc={docs[alonePage.key]}
          onRetry={() => retry(alonePage)}
          onClose={() => setAlone(null)}
        />
      ) : null}
    </div>
  );
}
