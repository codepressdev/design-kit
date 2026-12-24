import { PLAN_SNAPSHOT_MAX_CHARS, type PlanField } from "./planBridge.ts";
import { beginSurfaceCheck, type SurfaceCheck } from "./surfaceCheck.ts";

const placeOf = ({ path, kind, nth, of }: PlanField) =>
  JSON.stringify([path, kind, nth, of]);

/** Whether there is anything in it to lose: not in a text the person emptied,
 *  nor in a box they left unchecked. */
const holdsValue = ({ value }: PlanField) =>
  Array.isArray(value) ? value.some((each) => each !== "") : !!value;

/** How many of the fields that held a value are missing, or hold another. */
export function lostFieldCount(
  held: readonly PlanField[],
  now: readonly PlanField[],
): number {
  const said = new Map(
    now.map((field) => [placeOf(field), JSON.stringify(field.value)]),
  );
  return held.filter(
    (field) =>
      holdsValue(field) &&
      said.get(placeOf(field)) !== JSON.stringify(field.value),
  ).length;
}

/**
 * Whether what a person typed in a page is there again when its frame has
 * started anew (#34168): checked at the new frame's first settled snapshot,
 * and said with `beginSurfaceCheck`.
 *
 * It keeps its own record of what the page held. What the canvas gives back
 * (`PageMemory.fields`) is let go for a Reset and for a loss alike.
 */
export class TypedCheck {
  /** The fields the person changed, as the page last said them in use, and
   *  the key of the HTML they were changed in. */
  private held: { of: string; list: PlanField[] } | null = null;
  private check: SurfaceCheck | null = null;
  private given = false;

  /** A frame of the page starts, of the HTML with this key. The key is only
   *  worked out when there is something to check. */
  frameStarts(keyOf: () => string | null | undefined): void {
    this.cancel();
    if (this.held?.list.some(holdsValue) && this.held.of === keyOf()) {
      this.given = false;
      this.check = beginSurfaceCheck("input_lost");
    }
  }

  /** Its fields were sent to the new frame. */
  gaveBack(): void {
    this.given = true;
  }

  /** The page said its DOM (`length` characters), with the fields changed in
   *  the HTML with the key `of`. */
  said(
    fields: PlanField[] | undefined,
    of: string | null,
    { settled, length }: { settled: boolean; length: number },
  ): void {
    const { held, check } = this;
    // Until it settles, some may still be on their way.
    if (check && !settled) return;
    // Left out for their size, not gone: what is in the page isn't known.
    if (
      !fields &&
      held &&
      length + JSON.stringify(held.list).length > PLAN_SNAPSHOT_MAX_CHARS
    )
      return this.cancel();
    this.check = null;
    this.held = fields && of !== null ? { of, list: fields } : null;
    if (!check || !held) return;
    const lost = lostFieldCount(held.list, fields ?? []);
    if (lost > 0) check.end("failed", lost);
    else check.end("passed");
  }

  /** The page is too large to say its fields. If none were given to it, those
   *  it held are gone. */
  cannotSay(): void {
    const { held, check } = this;
    if (!check || !held || this.given) return this.cancel();
    this.check = null;
    this.held = null;
    check.end("failed", held.list.filter(holdsValue).length);
  }

  /** The person used the new frame, or it went: what it holds says nothing. */
  cancel(): void {
    this.check?.end("cancelled");
    this.check = null;
  }

  /** The page was reset. */
  forget(): void {
    this.cancel();
    this.held = null;
  }

  /** The page has other HTML now, which starts with nothing typed. */
  htmlIs(keyOf: () => string | null | undefined): void {
    if (this.held && this.held.of !== keyOf()) this.forget();
  }
}
