import {
  beginSurfaceCheck,
  type RestStale,
  type SurfaceCheck,
} from "./surfaceCheck.ts";

/** How many more characters a page must show than its copy did, with no more
 *  pieces, for that to be content: fewer can be a clock or a counter. */
export const REST_MORE_CHARS = 20;
/** How long after the pointer left a page it is asked whether it still shows
 *  more: a tooltip may take a moment to close. Well under how long the canvas
 *  keeps the frame of a page that changed under the pointer. */
export const REST_ASK_MS = 500;
/** The same for a page that changed nothing under the pointer, as when that came
 *  back to it: the canvas lets its frame go `PLAN_HOVER_PROMOTE_MS` after the
 *  pointer left. A tooltip opened in an earlier visit can still be in it. */
export const REST_ASK_SOON_MS = 250;

/** What a page's DOM snapshot says of how much of it is seen. */
export interface RestLook {
  settled?: boolean;
  waiting?: boolean;
  /** `count:hash`: how many pieces of text and pictures are seen. */
  look?: string;
  /** How many characters of text are seen. */
  chars?: number;
}

/** The copy a page rests on. */
export interface RestCopy extends RestLook {
  /** The person changed something in the page it is of. */
  theirs?: boolean;
  /** What they typed in it, said with it. */
  fields?: unknown;
  /** Where they scrolled it to: a page can show more as it is scrolled. */
  place?: unknown;
}

interface Amount {
  pieces: number;
  chars: number | undefined;
}

/** How much a finished page shows; null for one still on its way, and where
 *  it was not asked for. */
function amountOf({ settled, waiting, look, chars }: RestLook): Amount | null {
  const pieces = /^(\d{1,9}):/.exec(look ?? "")?.[1];
  return settled && !waiting && pieces !== undefined
    ? { pieces: Number(pieces), chars }
    : null;
}

const showsMore = (now: Amount, before: Amount) =>
  now.pieces > before.pieces ||
  (now.chars !== undefined &&
    before.chars !== undefined &&
    now.chars - before.chars >= REST_MORE_CHARS);

/**
 * Whether the still copy a page rests on misses content that its live page
 * shows (#36475): a copy taken too early says "Loading" until someone reaches
 * for the page. Said with `beginSurfaceCheck`, as counts and times only.
 *
 * It begins as the page's frame starts and is open until that goes: content a
 * request brings can come long after the page went quiet. What shows more is
 * asked again before it is said (`ask`), with the pointer out of the frame, as
 * a tooltip shows more too.
 */
export class RestCheck {
  /** What the last finished page showed, and the width it was drawn at: another
   *  shows other parts of a page that follows it, of the same HTML. */
  private drawn: { look?: string; width: number } | null = null;
  private open: {
    check: SurfaceCheck;
    of: string;
    began: number;
    width: number;
    copy: Amount;
    /** The live page as it first finished, and whether the pointer was in it. */
    first: { amount: Amount; pointed: boolean } | null;
    /** The live page as it was said last. */
    last: Amount | null;
    /** Since when it shows more. */
    moreAt: number | null;
    /** The question an answer is due to. */
    asked: number | null;
  } | null = null;
  private questions = 0;

  /** A frame of the page starts, over `copy`, of the HTML with this key. */
  frameStarts(
    copy: RestCopy | null | undefined,
    width: number,
    keyOf: () => string | null | undefined,
  ): void {
    this.frameGoes();
    const used = copy?.theirs || copy?.fields || copy?.place;
    const amount = copy && !used && amountOf(copy);
    if (!amount) return;
    // The canvas can keep a copy of the same HTML from before its width changed.
    if (this.drawn?.width !== width || this.drawn.look !== copy.look) return;
    const of = keyOf();
    if (typeof of !== "string") return;
    this.open = {
      check: beginSurfaceCheck("rest_stale"),
      of,
      began: Date.now(),
      width,
      copy: amount,
      first: null,
      last: null,
      moreAt: null,
      asked: null,
    };
  }

  /** A frame of the page, one that draws its copy too, said what it shows. */
  said(said: RestLook, width: number, pointed: boolean): void {
    const now = amountOf(said);
    if (now) this.drawn = { look: said.look, width };
    const { open } = this;
    if (!open) return;
    if (width !== open.width) return this.cancel();
    if (!now) {
      // Loaded anew in its frame, or not finished yet.
      open.first = open.last = open.moreAt = open.asked = null;
      return;
    }
    open.first ??= { amount: now, pointed };
    open.last = now;
    if (showsMore(now, open.copy)) open.moreAt ??= Date.now();
    else open.moreAt = open.asked = null;
  }

  /** The number of the question the page is to answer. No other counts. */
  get question(): number | null {
    return this.open?.asked ?? null;
  }

  /** The pointer is out of its frame: what shows more is to be asked again. */
  ask(): void {
    if (this.open && this.open.moreAt !== null)
      this.open.asked ??= this.questions += 1;
  }

  /** The pointer is in its frame: an answer could be of a tooltip. */
  pointerIn(): void {
    if (this.open) this.open.asked = null;
  }

  /** What the page shows now, some time after the pointer left it. */
  answered(answer: RestLook & { question: number }, width: number): void {
    const { open } = this;
    if (!open || open.asked !== answer.question) return;
    this.said(answer, width, false);
    if (!this.open) return;
    const { copy, first, last, moreAt } = open;
    if (!first || !last || moreAt === null) return;
    this.open = null;
    const found: RestStale = {
      piecesAtRest: copy.pieces,
      piecesLive: last.pieces,
      ...(copy.chars !== undefined && { charsAtRest: copy.chars }),
      ...(last.chars !== undefined && { charsLive: last.chars }),
      liveMs: Math.max(0, moreAt - open.began),
      // What it showed more at first may have been a tooltip.
      afterSettle:
        !showsMore(first.amount, copy) ||
        (first.pointed && showsMore(last, first.amount)),
    };
    open.check.end("failed", found);
  }

  /** Its frame goes. */
  frameGoes(): void {
    const { open } = this;
    this.open = null;
    // Shown more and not asked in time: that says nothing.
    open?.check.end(open.last && open.moreAt === null ? "passed" : "cancelled");
  }

  /** The person used the page, so that what it shows can be their doing. */
  cancel(): void {
    this.open?.check.end("cancelled");
    this.open = null;
  }

  /** The page has the HTML with this key now. */
  htmlIs(keyOf: () => string | null | undefined): void {
    if (this.open && this.open.of !== keyOf()) this.cancel();
  }
}
