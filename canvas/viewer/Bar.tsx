/**
 * The local canvas's bar, above the canvas: its name, what it watches and
 * how many pages it has (the info popover lists the files it skipped), the
 * kinds of page on it, + Add, and Share with your team as the primary
 * button. Under 640px the chips go and the words shorten.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { Connection } from "./data.ts";
import { AlertIcon, CanvasMark, InfoIcon } from "./icons.tsx";
import { sourceChips, type ViewerConfig, type ViewerState } from "./model.ts";
import { PASTED_LABEL, pastedFileName, pastedKind } from "./paste.ts";
import { Popover } from "./popover.tsx";
import { shareCanvas } from "./share.ts";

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
  const restWords = `Also ${rest.map(chipWords).join(", ")}`;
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
        <span
          className="cpv-chip"
          data-testid="canvas-chips-more"
          title={restWords}
          aria-label={restWords}
        >
          +{rest.length}
        </span>
      ) : null}
    </span>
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

function ShareButton({
  config,
  state,
}: {
  config: ViewerConfig;
  state: ViewerState;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="cpv-button cpv-button--primary"
      data-testid="canvas-share"
      disabled={busy}
      aria-label="Share with your team"
      title="Share with your team on CodePress"
      onClick={() => {
        setBusy(true);
        void shareCanvas({ config, state }).finally(() => setBusy(false));
      }}
    >
      <span className="cpv-wide">Share with your team</span>
      <span className="cpv-narrow">Share</span>
    </button>
  );
}

export function CanvasBar({
  config,
  state,
  connection,
  onFiles,
  onLink,
  onPasteCode,
}: {
  config: ViewerConfig;
  state: ViewerState;
  connection: Connection;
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
      <ShareButton config={config} state={state} />
    </header>
  );
}
