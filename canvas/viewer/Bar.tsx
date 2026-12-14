/**
 * The local canvas's bar, above the canvas: its name, what it watches and
 * how many pages it has (the info popover lists the files it skipped), the
 * kinds of page on it (those with no room behind "+N", or "N kinds", which
 * open a list of them), + Add, and Share with your team as the primary
 * button. Under 640px the chips go and the words shorten.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { Connection } from "./data.ts";
import { AlertIcon, CanvasMark, InfoIcon } from "./icons.tsx";
import {
  sourceChips,
  type SharePrevious,
  type ShareStatus,
  type ViewerConfig,
  type ViewerState,
} from "./model.ts";
import { PASTED_LABEL, pastedFileName, pastedKind } from "./paste.ts";
import { Popover } from "./popover.tsx";
import { cancelShare, inviteToShare, shareCanvas } from "./share.ts";

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

/** A root as the bar shows it: a path outside the working folder by its
 *  folder's name (the whole path is in the info popover and the tooltip),
 *  so the page count is never what gets cut off. */
export function barRoot(root: string): string {
  if (/^https?:\/\//i.test(root)) return root;
  if (!/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(root)) return root;
  const parts = root.split(/[\\/]+/).filter(Boolean);
  return parts.at(-1) ?? root;
}

function statusWords(
  config: ViewerConfig,
  state: ViewerState,
  connection: Connection,
) {
  const where = state.roots.length
    ? state.roots.map(barRoot).join(", ")
    : "no folder";
  const pages = plural(state.pages.length, "page");
  if (config.mode === "static") {
    const when = config.exportedAt
      ? new Date(config.exportedAt).toLocaleDateString(undefined, {
          month: "short",
          day: "numeric",
        })
      : null;
    return {
      long: `${where} · ${pages} · exported${when ? ` ${when}` : ""}`,
      short: `${where} · ${state.pages.length}`,
    };
  }
  const verb = connection === "lost" ? "reconnecting to" : "watching";
  return {
    long: `${verb} ${where} · ${pages} · ${window.location.host}`,
    short: `${where} · ${state.pages.length}`,
  };
}

type Chip = ReturnType<typeof sourceChips>[number];

const chipWords = (chip: Chip) =>
  chip.count > 1 ? `${chip.label} · ${chip.count}` : chip.label;

/**
 * The source chips on one line: as many as fit, then a "+N" chip naming the
 * rest, so a hidden kind of page is never silently missing. Measured before
 * paint, and again when the bar's width changes.
 */
function Chips({ chips }: { chips: Chip[] }) {
  const row = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(chips.length);
  const [width, setWidth] = useState(0);
  const kinds = chips.map(chipWords).join("|");
  useLayoutEffect(() => setShown(chips.length), [kinds, width, chips.length]);
  // One chip fewer while any of them (or "+N") wraps; it ends, as `shown`
  // only goes down, to zero at most.
  useLayoutEffect(() => {
    const items = [...(row.current?.children ?? [])] as HTMLElement[];
    const top = items[0]?.offsetTop;
    if (top === undefined || shown <= 0) return;
    if (items.some((item) => item.offsetTop !== top)) setShown(shown - 1);
  }, [shown, kinds, width]);
  useEffect(() => {
    const element = row.current?.parentElement;
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const rest = chips.slice(shown);
  return (
    <span
      ref={row}
      className="cpv-chips"
      data-testid="canvas-chips"
      aria-label="Kinds of page"
    >
      {chips.slice(0, shown).map((chip) => (
        <span key={chip.kind} className="cpv-chip" data-kind={chip.kind}>
          {chip.label}
          {chip.count > 1 ? (
            <span className="cpv-chip-count"> · {chip.count}</span>
          ) : null}
        </span>
      ))}
      {rest.length ? (
        <KindsList
          chips={rest}
          label={
            shown
              ? `${rest.length} more kind${rest.length === 1 ? "" : "s"} of page`
              : "Kinds of page"
          }
          words={shown ? `+${rest.length}` : plural(rest.length, "kind")}
          testId={shown ? "canvas-chips-more" : "canvas-chips-kinds"}
        />
      ) : null}
    </span>
  );
}

/**
 * The kinds the chips had no room for, as a list a click, a tap or the
 * keyboard opens (Enter or Space; the arrow keys move along it; Escape
 * closes it), never a tooltip alone.
 */
function KindsList({
  chips,
  label,
  words,
  testId,
}: {
  chips: Chip[];
  label: string;
  words: string;
  testId: string;
}) {
  return (
    <Popover
      label={label}
      testId={testId}
      className="cpv-kinds"
      triggerClassName="cpv-chip cpv-chip--button"
      panelClassName="cpv-kinds-menu"
      fixed
      takeFocus
      trigger={() => <>{words}</>}
    >
      {() => (
        <>
          <p className="cpv-panel-title">{label}</p>
          <ul className="cpv-kinds-list">
            {chips.map((chip) => (
              <li
                key={chip.kind}
                className="cpv-kinds-item"
                data-testid="canvas-kinds-item"
                data-kind={chip.kind}
              >
                {chipWords(chip)}
              </li>
            ))}
          </ul>
        </>
      )}
    </Popover>
  );
}

function InfoPopover({
  config,
  state,
}: {
  config: ViewerConfig;
  state: ViewerState;
}) {
  return (
    <Popover
      label="About this canvas"
      testId="canvas-info"
      triggerClassName="cpv-icon-button"
      panelClassName="cpv-panel--start cpv-info"
      trigger={() => <InfoIcon />}
    >
      {() => (
        <>
          <p className="cpv-panel-title">
            {config.mode === "static" ? "Exported canvas" : "Watching"}
          </p>
          <ul className="cpv-plain-list">
            {state.roots.map((root) => (
              <li key={root} className="cpv-mono">
                {root}
              </li>
            ))}
          </ul>
          {config.mode === "live" ? (
            <p className="cpv-muted">
              Layout saved in{" "}
              <span className="cpv-mono">{state.layoutFile}</span>
            </p>
          ) : null}
          <p className="cpv-panel-title" data-testid="canvas-skipped-title">
            {state.skipped.length
              ? `Skipped ${plural(state.skipped.length, "file")}`
              : "No files skipped"}
          </p>
          {state.skipped.length ? (
            <ul
              className="cpv-plain-list cpv-skipped"
              data-testid="canvas-skipped"
            >
              {state.skipped.map((each) => (
                <li key={each.key}>
                  <span className="cpv-mono">{each.key}</span>{" "}
                  <span className="cpv-muted">— {each.reason}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="cpv-muted">
              Pages are .html, .jsx, .tsx, .mmd, .svg, .png, .jpg, .webp, .gif,
              .md and .url files.
            </p>
          )}
        </>
      )}
    </Popover>
  );
}

/** The file types + Add takes, as a file input's `accept`. */
const ADD_ACCEPT =
  ".html,.htm,.jsx,.tsx,.mmd,.mermaid,.svg,.png,.jpg,.jpeg,.webp,.gif,.md,.markdown,.url";

type AddTab = "files" | "paste";

/** + Add's two tabs, as a tab list: the arrow keys move between them. */
function AddTabs({
  tab,
  onTab,
}: {
  tab: AddTab;
  onTab: (tab: AddTab) => void;
}) {
  const tabs: { id: AddTab; words: string }[] = [
    { id: "files", words: "Files & URL" },
    { id: "paste", words: "Paste code" },
  ];
  return (
    <div
      className="cpv-tabs"
      role="tablist"
      aria-label="Add to the canvas"
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const next = tab === "files" ? "paste" : "files";
        onTab(next);
        event.currentTarget
          .querySelector<HTMLElement>(`[data-tab="${next}"]`)
          ?.focus();
      }}
    >
      {tabs.map((each) => (
        <button
          key={each.id}
          type="button"
          role="tab"
          id={`cpv-add-tab-${each.id}`}
          aria-selected={tab === each.id}
          aria-controls={`cpv-add-panel-${each.id}`}
          tabIndex={tab === each.id ? 0 : -1}
          className="cpv-tab"
          data-tab={each.id}
          data-testid={`canvas-add-tab-${each.id}`}
          onClick={() => onTab(each.id)}
        >
          {each.words}
        </button>
      ))}
    </div>
  );
}

/** Paste code: HTML, a React component or a Mermaid diagram, saved as a
 *  new file in the folder. The text is held by + Add, so switching tabs or
 *  closing the popover keeps it until it is saved. */
function PasteCode({
  folder,
  text,
  setText,
  onPasteCode,
  close,
}: {
  folder: string;
  text: string;
  setText: (text: string) => void;
  onPasteCode: (name: string, text: string) => Promise<boolean>;
  close: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const kind = pastedKind(text);
  const name = kind ? pastedFileName(text, kind) : null;
  const save = () => {
    if (!kind || !name || busy) return;
    setBusy(true);
    void onPasteCode(name, text).then((ok) => {
      setBusy(false);
      if (ok) {
        setText("");
        close();
      }
    });
  };
  return (
    <form
      className="cpv-add-row"
      id="cpv-add-panel-paste"
      role="tabpanel"
      aria-labelledby="cpv-add-tab-paste"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <label htmlFor="cpv-add-code">
        Paste HTML, a React component (.jsx or .tsx) or a Mermaid diagram
      </label>
      <textarea
        id="cpv-add-code"
        className="cpv-input cpv-code-input"
        data-testid="canvas-add-code"
        rows={8}
        spellCheck={false}
        autoFocus
        placeholder={
          'export default function App() {\n  return <div className="p-6">Hello</div>;\n}'
        }
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            save();
          }
        }}
      />
      <p
        className={`cpv-paste-kind${text.trim() && !kind ? " cpv-paste-kind--none" : " cpv-muted"}`}
        data-testid="canvas-add-code-kind"
        aria-live="polite"
      >
        {!text.trim() ? (
          <>
            Saved as a new file in <span className="cpv-mono">{folder}</span>
          </>
        ) : kind && name ? (
          <>
            {PASTED_LABEL[kind]} · saves as{" "}
            <span className="cpv-mono">{name}</span>
          </>
        ) : (
          <>
            <AlertIcon />
            <span>This isn't HTML, JSX, TSX or Mermaid.</span>
          </>
        )}
      </p>
      <button
        type="submit"
        className="cpv-button cpv-button--small"
        data-testid="canvas-add-code-save"
        disabled={!kind || busy}
      >
        {busy ? "Saving…" : "Save as page"}
      </button>
    </form>
  );
}

function AddMenu({
  state,
  onFiles,
  onLink,
  onPasteCode,
}: {
  state: ViewerState;
  onFiles: (files: File[]) => void;
  onLink: (url: string) => Promise<boolean>;
  onPasteCode: (name: string, text: string) => Promise<boolean>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const [tab, setTab] = useState<AddTab>("files");
  const [code, setCode] = useState("");
  const folder = state.roots[0] ?? "the folder";
  return (
    <Popover
      label="Add"
      testId="canvas-add"
      triggerClassName="cpv-button"
      panelClassName="cpv-add"
      trigger={() => <>+ Add</>}
    >
      {(close) => (
        <>
          <AddTabs tab={tab} onTab={setTab} />
          {tab === "paste" ? (
            <PasteCode
              folder={folder}
              text={code}
              setText={setCode}
              onPasteCode={onPasteCode}
              close={close}
            />
          ) : (
            <div
              id="cpv-add-panel-files"
              role="tabpanel"
              aria-labelledby="cpv-add-tab-files"
            >
              <div className="cpv-add-row">
                <p>Drop .html, .jsx, .svg, .md or image files on the canvas</p>
                <button
                  type="button"
                  className="cpv-button cpv-button--small"
                  data-testid="canvas-add-choose"
                  onClick={() => input.current?.click()}
                >
                  Choose files…
                </button>
                <input
                  ref={input}
                  type="file"
                  multiple
                  hidden
                  accept={ADD_ACCEPT}
                  onChange={(event) => {
                    const files = [...(event.target.files ?? [])];
                    event.target.value = "";
                    if (files.length) {
                      onFiles(files);
                      close();
                    }
                  }}
                />
              </div>
              <form
                className="cpv-add-row"
                onSubmit={(event) => {
                  event.preventDefault();
                  void onLink(url).then((ok) => {
                    if (ok) {
                      setUrl("");
                      close();
                    }
                  });
                }}
              >
                <label htmlFor="cpv-add-url">
                  Paste a URL, or paste one anywhere on the canvas
                </label>
                <span className="cpv-add-field">
                  <input
                    id="cpv-add-url"
                    type="url"
                    inputMode="url"
                    placeholder="https://"
                    value={url}
                    onChange={(event) => setUrl(event.target.value)}
                    className="cpv-input"
                    data-testid="canvas-add-url"
                  />
                  <button
                    type="submit"
                    className="cpv-button cpv-button--small"
                    disabled={!url.trim()}
                  >
                    Add
                  </button>
                </span>
              </form>
              <p className="cpv-add-row cpv-add-note cpv-muted">
                Or have your agent write files into{" "}
                <span className="cpv-mono">{folder}</span>: they appear as they
                are saved.
              </p>
            </div>
          )}
        </>
      )}
    </Popover>
  );
}

/** Copies `text`; false when the page may not (not focused, no API). */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** The codes a second try can fix: CodePress or the network failing. */
const RETRYABLE = new Set(["offline", "unavailable", "failed", "rate_limited"]);

/** A stopped share's title, by what stopped it. */
function errorTitle(code: string): string {
  switch (code) {
    case "offline":
      return "Couldn’t reach CodePress";
    case "unavailable":
      return "CodePress had a problem";
    case "signin":
      return "Sign in again to share";
    case "link_disabled":
      return "This canvas’s link is turned off";
    case "limit":
      return "This canvas is too big to share";
    case "rate_limited":
      return "Shared too often";
    case "refused":
      return "CodePress refused the share";
    case "sign_in_in_page":
      return "A page holds your CodePress sign-in";
    default:
      return "Couldn’t share";
  }
}

/** The words under that title, without repeating it. */
function errorWords(code: string, message: string): string {
  const status = /\(HTTP (\d{3})\)/.exec(message)?.[1];
  switch (code) {
    case "offline":
      return "Check your connection, then try again.";
    case "unavailable":
      return `Something went wrong on CodePress’s side${status ? ` (HTTP ${status})` : ""}. Try again in a moment.`;
    case "signin":
      return "Your CodePress sign-in ended or didn’t go through.";
    case "refused": {
      const said =
        /^CodePress refused the share(?: \(HTTP \d{3}\))?: ([\s\S]*)$/.exec(
          message,
        );
      return said ? `${said[1]}${status ? ` (HTTP ${status})` : ""}` : message;
    }
    default:
      return message;
  }
}

/** The last good link, kept on view after a share that stopped. */
function PreviousLink({
  previous,
  copied,
  onCopied,
  onShareAgain,
  busy = false,
}: {
  previous: SharePrevious;
  copied: string | null;
  onCopied: (link: string) => void;
  /** Shown when the panel has no other way to share again. */
  onShareAgain?: () => void;
  busy?: boolean;
}) {
  return (
    <div className="cpv-share-previous" data-testid="canvas-share-previous">
      <p className="cpv-muted">
        {previous.orgName ? (
          <>
            Your team link still works for <strong>{previous.orgName}</strong>.
          </>
        ) : (
          "This canvas’s last team link:"
        )}
      </p>
      <div className="cpv-share-field">
        <input
          className="cpv-input"
          readOnly
          value={previous.link}
          aria-label="Team link"
          data-testid="canvas-share-previous-link"
          onFocus={(event) => event.currentTarget.select()}
        />
        <button
          type="button"
          className="cpv-button cpv-button--small"
          data-testid="canvas-share-previous-copy"
          onClick={() => {
            void copyText(previous.link).then((ok) => {
              if (ok) onCopied(previous.link);
            });
          }}
        >
          {copied === previous.link ? "Copied" : "Copy"}
        </button>
      </div>
      {onShareAgain ? (
        <p className="cpv-share-actions">
          <button
            type="button"
            className="cpv-button cpv-button--small"
            data-testid="canvas-share-again"
            disabled={busy}
            onClick={onShareAgain}
          >
            Share again
          </button>
          <span className="cpv-muted">Uploads the canvas as it is now.</span>
        </p>
      ) : null}
    </div>
  );
}

/**
 * Share with your team, and what follows it: "Finish in your browser…"
 * with a short explainer while the person signs in, "Uploading N pages…",
 * then "Shared ✓" with the link (copied), Copy, who can open it, and an
 * Invite box. A cancelled sign-in comes back to the button with a short
 * note; anything else that stopped the share says what, by name.
 */
/** Whether one of the bar's other panels (+ Add, a kinds list) is open. A
 *  share status that arrives then (the link, after the person went on to
 *  paste code) does not open Share's panel over it: the button says so. */
function otherPanelOpen(own: HTMLElement | null): boolean {
  return Array.from(document.querySelectorAll(".cpv-panel")).some(
    (panel) => !own?.contains(panel),
  );
}

export function ShareControl({
  config,
  state,
  status,
}: {
  config: ViewerConfig;
  state: ViewerState;
  status: ShareStatus;
}) {
  const [busy, setBusy] = useState(false);
  /** The status the person has closed the panel of: shown as the button. */
  const [closed, setClosed] = useState<ShareStatus | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const link = status.phase === "done" ? status.link : null;

  // The link is copied as it arrives; if this tab is not focused then (the
  // person is still in the sign-in tab), as soon as it is.
  useEffect(() => {
    if (!link || copied === link) return undefined;
    let gone = false;
    const attempt = () => {
      void copyText(link).then((ok) => {
        if (ok && !gone) setCopied(link);
      });
    };
    attempt();
    window.addEventListener("focus", attempt);
    return () => {
      gone = true;
      window.removeEventListener("focus", attempt);
    };
  }, [link, copied]);

  useEffect(() => {
    setClosed(otherPanelOpen(box.current) ? status : null);
    if (status.phase !== "signin") setBlocked(false);
  }, [status]);

  // An invite sent, here or after the sign-in it needed: the box is cleared,
  // so the same people are not invited twice.
  const inviteSent =
    status.phase === "done" && status.invite?.phase === "sent"
      ? status.invite
      : null;
  useEffect(() => {
    if (inviteSent) setEmail("");
  }, [inviteSent]);

  const open =
    closed !== status &&
    (status.phase === "signin" ||
      status.phase === "done" ||
      status.phase === "error" ||
      (status.phase === "idle" && Boolean(status.note)));
  const close = (focus = false) => {
    setClosed(status);
    if (focus) button.current?.focus();
  };

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close(true);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  });

  const share = (changeOrg = false) => {
    setBusy(true);
    setClosed(null);
    void shareCanvas({ config, state, status, changeOrg })
      .then((result) =>
        setBlocked(
          Boolean(result.status && "blocked" in result && result.blocked),
        ),
      )
      .finally(() => setBusy(false));
  };

  const phase = status.phase;
  const signingIn = phase === "signin";
  const uploading = phase === "uploading";
  const previous =
    status.phase === "error" || status.phase === "idle"
      ? status.previous
      : undefined;
  const shared = phase === "done" || Boolean(previous);
  const pages = "pages" in status ? status.pages : state.pages.length;
  const label = signingIn
    ? { wide: "Finish in your browser…", narrow: "Signing in…" }
    : uploading
      ? { wide: `Uploading ${plural(pages, "page")}…`, narrow: "Uploading…" }
      : shared
        ? { wide: "Shared ✓", narrow: "Shared ✓" }
        : { wide: "Share with your team", narrow: "Share" };

  return (
    <div
      ref={box}
      className="cpv-popover cpv-share"
      data-testid="canvas-share-box"
    >
      <button
        ref={button}
        type="button"
        className={`cpv-button ${shared ? "" : "cpv-button--primary"}`}
        data-testid="canvas-share"
        data-phase={phase}
        disabled={busy || uploading}
        aria-busy={signingIn || uploading}
        aria-expanded={config.mode === "live" ? open : undefined}
        aria-label={label.wide}
        title={
          config.mode === "live"
            ? "Share this canvas with your team on CodePress"
            : "Share with your team on CodePress"
        }
        onClick={() => {
          if (signingIn || shared) {
            if (open) close();
            else setClosed(null);
            return;
          }
          share();
        }}
      >
        <span className="cpv-wide">{label.wide}</span>
        <span className="cpv-narrow">{label.narrow}</span>
      </button>
      {open && status.phase === "signin" ? (
        <div
          className="cpv-panel cpv-share-panel"
          role="dialog"
          aria-label="Sign in to CodePress to share"
          data-testid="canvas-share-signin"
        >
          <p className="cpv-panel-title">Sign in to CodePress to share</p>
          <p className="cpv-muted">
            {blocked
              ? "Open the sign-in page to go on. "
              : "We opened CodePress in your browser. "}
            New here? Sign up: a workspace for your team is created for you.
            Your {plural(status.pages, "page")}{" "}
            {status.pages === 1 ? "uploads" : "upload"} as soon as you’re back.
          </p>
          <p className="cpv-share-actions">
            <a
              className={`cpv-button cpv-button--small ${blocked ? "cpv-button--primary" : ""}`}
              href={status.signInUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="canvas-share-signin-link"
            >
              Open the sign-in page
            </a>
            <button
              type="button"
              className="cpv-button cpv-button--small"
              data-testid="canvas-share-cancel"
              onClick={() => void cancelShare(config)}
            >
              Cancel
            </button>
          </p>
        </div>
      ) : null}
      {open && status.phase === "idle" && status.note ? (
        <div
          className="cpv-panel cpv-share-panel"
          role="status"
          data-testid="canvas-share-note"
        >
          <p>{status.note}</p>
          {status.previous ? (
            <PreviousLink
              previous={status.previous}
              copied={copied}
              onCopied={setCopied}
              onShareAgain={() => share()}
              busy={busy}
            />
          ) : null}
        </div>
      ) : null}
      {open && status.phase === "error" ? (
        <div
          className="cpv-panel cpv-share-panel"
          role="alert"
          data-testid="canvas-share-error"
          data-code={status.code}
        >
          <p className="cpv-panel-title">{errorTitle(status.code)}</p>
          {status.code === "link_disabled" && status.actionUrl ? (
            <>
              <p className="cpv-muted">
                Sharing again leaves it off. Turn sharing back on in CodePress,
                then share again.
              </p>
              <p className="cpv-share-actions">
                <a
                  className="cpv-button cpv-button--small cpv-button--primary"
                  href={status.actionUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="canvas-share-fix"
                >
                  Turn sharing back on
                </a>
                <button
                  type="button"
                  className="cpv-button cpv-button--small"
                  data-testid="canvas-share-again"
                  disabled={busy}
                  onClick={() => share()}
                >
                  Share again
                </button>
              </p>
            </>
          ) : (
            <p className="cpv-muted cpv-share-words">
              {errorWords(status.code, status.message)}
            </p>
          )}
          {status.code === "signin" ? (
            <p className="cpv-share-actions">
              <button
                type="button"
                className="cpv-button cpv-button--small cpv-button--primary"
                data-testid="canvas-share-signin-again"
                disabled={busy}
                onClick={() => share()}
              >
                Sign in
              </button>
            </p>
          ) : RETRYABLE.has(status.code) ? (
            <p className="cpv-share-actions">
              <button
                type="button"
                className="cpv-button cpv-button--small cpv-button--primary"
                data-testid="canvas-share-retry"
                disabled={busy}
                onClick={() => share()}
              >
                Try again
              </button>
            </p>
          ) : status.code === "sign_in_in_page" && !status.previous ? (
            <p className="cpv-share-actions">
              <button
                type="button"
                className="cpv-button cpv-button--small"
                data-testid="canvas-share-again"
                disabled={busy}
                onClick={() => share()}
              >
                Share again
              </button>
            </p>
          ) : null}
          {status.previous ? (
            <PreviousLink
              previous={status.previous}
              copied={copied}
              onCopied={setCopied}
              onShareAgain={
                status.code === "signin" || RETRYABLE.has(status.code)
                  ? undefined
                  : () => share()
              }
              busy={busy}
            />
          ) : null}
        </div>
      ) : null}
      {open && status.phase === "done" ? (
        <div
          className="cpv-panel cpv-share-panel"
          role="dialog"
          aria-label="Team link"
          data-testid="canvas-share-done"
        >
          <p className="cpv-panel-title" data-testid="canvas-share-title">
            {copied === status.link
              ? "Team link ready — copied"
              : "Team link ready"}
          </p>
          <div className="cpv-share-field">
            <input
              className="cpv-input"
              readOnly
              value={status.link}
              aria-label="Team link"
              data-testid="canvas-share-link"
              onFocus={(event) => event.currentTarget.select()}
            />
            <button
              type="button"
              className="cpv-button cpv-button--small"
              data-testid="canvas-share-copy"
              onClick={() => {
                void copyText(status.link).then((ok) => {
                  if (ok) setCopied(status.link);
                });
              }}
            >
              {copied === status.link ? "Copied" : "Copy"}
            </button>
          </div>
          <p className="cpv-muted">
            Only people in <strong>{status.orgName}</strong> can open it.
            Sharing again updates the same link.
          </p>
          <p className="cpv-share-actions">
            <button
              type="button"
              className="cpv-button cpv-button--small"
              data-testid="canvas-share-again"
              disabled={busy}
              onClick={() => share()}
            >
              Share again
            </button>
            <span className="cpv-muted">Uploads the canvas as it is now.</span>
          </p>
          {status.orgCount > 1 ? (
            <p className="cpv-muted" data-testid="canvas-share-org">
              Shared to {status.orgName} ·{" "}
              <button
                type="button"
                className="cpv-link-button"
                data-testid="canvas-share-change-org"
                onClick={() => share(true)}
              >
                change
              </button>
            </p>
          ) : null}
          <form
            className="cpv-share-field"
            onSubmit={(event) => {
              event.preventDefault();
              void inviteToShare(config, email);
            }}
          >
            <input
              className="cpv-input"
              type="email"
              multiple
              placeholder="teammate@example.com"
              aria-label="Invite by email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              data-testid="canvas-share-email"
            />
            <button
              type="submit"
              className="cpv-button cpv-button--small"
              disabled={!email.trim() || status.invite?.phase === "sending"}
              data-testid="canvas-share-invite"
            >
              Invite
            </button>
          </form>
          {status.invite ? (
            <p
              className={`cpv-share-words ${status.invite.phase === "error" ? "cpv-share-bad" : "cpv-muted"}`}
              role={status.invite.phase === "error" ? "alert" : "status"}
              data-testid="canvas-share-invite-status"
            >
              {status.invite.message}
              {status.invite.phase === "signin" && status.invite.signInUrl ? (
                <>
                  {" "}
                  <a
                    className="cpv-link-button"
                    href={status.invite.signInUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="canvas-share-invite-signin-link"
                  >
                    Open it
                  </a>
                </>
              ) : null}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function CanvasBar({
  config,
  state,
  connection,
  share,
  onFiles,
  onLink,
  onPasteCode,
}: {
  config: ViewerConfig;
  state: ViewerState;
  connection: Connection;
  share: ShareStatus;
  onFiles: (files: File[]) => void;
  onLink: (url: string) => Promise<boolean>;
  onPasteCode: (name: string, text: string) => Promise<boolean>;
}) {
  const words = statusWords(config, state, connection);
  const chips = sourceChips(state.pages);
  return (
    <header className="cpv-bar" data-testid="canvas-bar">
      <CanvasMark />
      <strong className="cpv-name">canvas</strong>
      <span
        className="cpv-status"
        data-testid="canvas-status"
        data-connection={connection}
        title={state.roots.join(", ")}
      >
        <span className="cpv-wide">{words.long}</span>
        <span className="cpv-narrow">{words.short}</span>
      </span>
      <InfoPopover config={config} state={state} />
      <span className="cpv-spacer" />
      {chips.length ? <Chips chips={chips} /> : null}
      {config.mode === "live" && config.canAdd ? (
        <AddMenu
          state={state}
          onFiles={onFiles}
          onLink={onLink}
          onPasteCode={onPasteCode}
        />
      ) : null}
      {config.canShare === false ? null : (
        <ShareControl config={config} state={state} status={share} />
      )}
    </header>
  );
}
