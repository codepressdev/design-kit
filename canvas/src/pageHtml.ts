/**
 * #33479: a page's HTML as its host lends it to the canvas. A canvas's
 * callbacks keep what they were first drawn with until it closes, and a
 * browser keeps the last props of what it draws, so a text handed over as a
 * prop is held long after the page went back to its picture. What the canvas
 * keeps instead is this: a name for the text and a way to read it, which the
 * host empties when it lets the page go.
 *
 * Framework-free, so `node --test` can assert it.
 */
import { htmlScreenViewport, type PageViewport } from "./canvasModel.ts";
import { forgetPlanBridge } from "./planBridge.ts";
import { planPagePaper, twinHash, type PlanPagePaper } from "./shadowTwin.ts";

/** A page's HTML, for `PlanCanvasPage.html`: the same object while it is the
 *  same text. */
export interface PlanPageHtml {
  /** Names the text (`planHtmlKey`). */
  readonly key: string;
  /** The text, or null once the host let it go. */
  read(): string | null;
  /** The screen the text says it was drawn for (`htmlScreenViewport`), known
   *  after the text is let go too. Absent, it is read from the text. */
  readonly screenViewport?: PageViewport | null;
}

/** The host's end of it. */
export interface HeldPlanPageHtml extends PlanPageHtml {
  /** The paper its live frame and its twin are drawn on (`planPagePaper`),
   *  worked out once: it reads all of the page's CSS. */
  readonly paper: PlanPagePaper;
  readonly screenViewport: PageViewport | null;
  /** Lets the text go, for everyone who was lent it. */
  release(): void;
}

/** A key for a page's HTML: its length and `twinHash`, never the text. The
 *  length keeps two texts apart even where their hashes meet (#30849). */
export function planHtmlKey(html: string): string {
  return `${html.length}:${twinHash(html)}`;
}

/** How long a page's HTML is, in characters, whether or not a lent one has
 *  been let go. */
export const pageHtmlLength = (html: string | PlanPageHtml): number =>
  typeof html === "string" ? html.length : parseInt(html.key, 10);

export function holdPlanPageHtml(html: string): HeldPlanPageHtml {
  let text: string | null = html;
  let key: string | null = null;
  let paper: PlanPagePaper | null = null;
  // Undefined until asked for: null is an answer.
  let screen: PageViewport | null | undefined;
  const screenOf = () =>
    screen === undefined ? (screen = htmlScreenViewport(text ?? "")) : screen;
  return {
    get key() {
      return (key ??= planHtmlKey(text ?? ""));
    },
    get paper() {
      return (paper ??= planPagePaper(text));
    },
    get screenViewport() {
      return screenOf();
    },
    read: () => text,
    release: () => {
      // Named before it goes, so its name never changes.
      key ??= planHtmlKey(text ?? "");
      paper ??= planPagePaper(text);
      screenOf();
      if (text !== null) forgetPlanBridge(text);
      text = null;
    },
  };
}

type PageHtml = string | PlanPageHtml | null | undefined;

export const isPlanPageHtml = (html: PageHtml): html is PlanPageHtml =>
  typeof html === "object" && html !== null;

/** Whether there is a text: not null (none to be had) nor absent. */
export const hasPageHtml = (html: PageHtml): html is string | PlanPageHtml =>
  typeof html === "string" || isPlanPageHtml(html);

/** What tells one page's HTML from another: a lent one's key, else the value
 *  itself. */
export const pageHtmlSource = (html: PageHtml): string | null | undefined =>
  isPlanPageHtml(html) ? html.key : html;

/** The text itself. Read where it is used and never kept. */
export const readPageHtml = (html: string | PlanPageHtml): string =>
  typeof html === "string" ? html : (html.read() ?? "");

/** The screen the page says it was drawn for (`htmlScreenViewport`): null
 *  when it says none, undefined when there is no text left to tell by. */
export function pageHtmlScreenViewport(
  html: PageHtml,
): PageViewport | null | undefined {
  if (!hasPageHtml(html)) return undefined;
  if (typeof html === "string") return htmlScreenViewport(html);
  if (html.screenViewport !== undefined) return html.screenViewport;
  const text = html.read();
  return text === null ? undefined : htmlScreenViewport(text);
}
