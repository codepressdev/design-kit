/**
 * The card a page's runtime draws in place of the page when it cannot run
 * it: an import the canvas does not bundle, a syntax error, an error thrown
 * while rendering. Plain DOM with inline styles, so neither the page's own
 * CSS nor Tailwind's reset changes it.
 */

export type CardKind =
  | "unsupported-import"
  | "syntax-error"
  | "render-error"
  | "no-component";

export interface CardContent {
  kind: CardKind;
  title: string;
  /** Plain sentences under the title. */
  lines?: string[];
  /** Monospaced lines: the names, or the source around an error. */
  code?: { text: string; mark?: boolean }[];
}

const FONT =
  '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif';
const MONO =
  'ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  style: Partial<CSSStyleDeclaration>,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node.style, style);
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Draws the card in `into`, replacing what it held. */
export function showCard(into: HTMLElement, content: CardContent): void {
  into.replaceChildren();
  const page = el("div", {
    boxSizing: "border-box",
    padding: "24px",
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "center",
    background: "#f6f7f9",
    font: `14px/1.5 ${FONT}`,
    color: "#1f2328",
  });
  const card = el("div", {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "560px",
    padding: "20px",
    border: "1px solid #d8dee4",
    borderRadius: "10px",
    background: "#fff",
    boxShadow: "0 1px 2px rgba(0,0,0,.06)",
  });
  card.setAttribute("role", "alert");
  card.dataset.cpcCard = content.kind;
  const title = el(
    "p",
    { margin: "0 0 8px", fontSize: "15px", fontWeight: "600" },
    content.title,
  );
  title.dataset.cpcCardTitle = "";
  card.append(title);
  for (const line of content.lines ?? [])
    card.append(el("p", { margin: "0 0 8px", color: "#59636e" }, line));
  if (content.code?.length) {
    const pre = el("pre", {
      margin: "12px 0 0",
      padding: "10px 12px",
      borderRadius: "6px",
      background: "#f6f8fa",
      font: `12px/1.6 ${MONO}`,
      whiteSpace: "pre-wrap",
      overflowWrap: "anywhere",
      overflow: "auto",
    });
    for (const line of content.code) {
      const row = el(
        "span",
        {
          display: "block",
          background: line.mark ? "#ffebe9" : "transparent",
          color: line.mark ? "#82071e" : "inherit",
        },
        line.text,
      );
      pre.append(row);
    }
    card.append(pre);
  }
  page.append(card);
  into.append(page);
}

/** The source's lines around `line` (1-based), numbered, the line marked. */
export function excerpt(
  source: string,
  line: number,
  around = 2,
): { text: string; mark?: boolean }[] {
  const lines = source.split(/\r?\n/);
  const first = Math.max(1, line - around);
  const last = Math.min(lines.length, line + around);
  const width = String(last).length;
  const out: { text: string; mark?: boolean }[] = [];
  for (let at = first; at <= last; at += 1)
    out.push({
      text: `${String(at).padStart(width)} | ${lines[at - 1] ?? ""}`,
      mark: at === line,
    });
  return out;
}

/** The page's own source and file name, put in the page by the canvas. */
export function readSource(): { file: string; source: string } | null {
  const node = document.getElementById("cpc-page-source");
  if (!node?.textContent) return null;
  try {
    const parsed = JSON.parse(node.textContent) as {
      file?: unknown;
      source?: unknown;
    };
    if (typeof parsed.source !== "string") return null;
    return {
      file: typeof parsed.file === "string" ? parsed.file : "page",
      source: parsed.source,
    };
  } catch {
    return null;
  }
}
