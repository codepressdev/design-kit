/**
 * A composed page's state groups (#30658): the `data-kit-state="<group>:
 * <state>"` elements the design kit's behaviour layer switches. A page's
 * frame says them (`cp-plan-kit-states`) and is switched by the canvas
 * (`planSetKitState`, `planResetKitState`); a page drawn as its Static Twin
 * has them read from, and written into, its HTML here, so the canvas's state
 * strip works on a twin as on a live frame.
 */

/** One group: its states once each, in page order, and the one shown ("" if
 *  none is). */
export interface PlanKitGroup {
  group: string;
  states: string[];
  active: string;
}

export const PLAN_KIT_MAX_GROUPS = 24;
export const PLAN_KIT_MAX_STATES = 24;
export const PLAN_KIT_MAX_NAME = 200;

/** What the canvas switches a page's group with. */
export function planSetKitState(
  group: string,
  state: string,
): { type: "cp-plan-set-kit-state"; group: string; state: string } {
  return { type: "cp-plan-set-kit-state", group, state };
}

/** What the canvas puts a page's groups (or one) back as it loaded with. */
export function planResetKitState(group?: string): {
  type: "cp-plan-reset-kit-state";
  group?: string;
} {
  return group === undefined
    ? { type: "cp-plan-reset-kit-state" }
    : { type: "cp-plan-reset-kit-state", group };
}

function kitName(value: unknown): string | null {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= PLAN_KIT_MAX_NAME
    ? value
    : null;
}

/** The groups of a `cp-plan-kit-states` message, checked and bounded, or
 *  null when it is not one. */
export function parseKitGroups(value: unknown): PlanKitGroup[] | null {
  if (!Array.isArray(value)) return null;
  const out: PlanKitGroup[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (out.length >= PLAN_KIT_MAX_GROUPS) break;
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    const group = kitName(entry.group);
    if (!group || seen.has(group)) continue;
    const states: string[] = [];
    if (Array.isArray(entry.states))
      for (const state of entry.states) {
        if (states.length >= PLAN_KIT_MAX_STATES) break;
        const name = kitName(state);
        if (name && !states.includes(name)) states.push(name);
      }
    const active = kitName(entry.active) ?? "";
    seen.add(group);
    out.push({ group, states, active: states.includes(active) ? active : "" });
  }
  return out;
}

/** The groups worth a strip: two states or more. */
export function switchableKitGroups(
  groups: readonly PlanKitGroup[] | null | undefined,
): PlanKitGroup[] {
  return (groups ?? []).filter((group) => group.states.length > 1);
}

// ── In a page's HTML ────────────────────────────────────────────────────────

interface KitTag {
  start: number;
  end: number;
  /** "" when its `data-kit-state` names no group: still one of the
   *  elements `[data-kit-state]` matches. */
  group: string;
  state: string;
  hidden: boolean;
  /** Where its `hidden` attribute is, to take it out. */
  hiddenAt: [number, number] | null;
}

const ATTR =
  /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gy;

function decode(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** Every start tag carrying `data-kit-state`, in document order. Comments,
 *  scripts, styles and templates are skipped, as `querySelectorAll` does. */
function kitTags(html: string): KitTag[] {
  if (!html.includes("data-kit-state")) return [];
  const out: KitTag[] = [];
  const skip =
    /<!--[\s\S]*?(?:-->|$)|<(script|style|template|textarea|title)(?=[\s/>])[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/giy;
  let at = 0;
  while (at < html.length) {
    const lt = html.indexOf("<", at);
    if (lt < 0) break;
    skip.lastIndex = lt;
    const skipped = skip.exec(html);
    if (skipped) {
      // A raw-text element's own start tag may still carry the attribute.
      if (skipped[1]) {
        const tag = readTag(html, lt);
        if (tag) out.push(tag);
      }
      at = skip.lastIndex;
      continue;
    }
    if (/[a-zA-Z]/.test(html[lt + 1] ?? "")) {
      const tag = readTag(html, lt);
      if (tag) {
        out.push(tag);
        at = tag.end;
        continue;
      }
      const close = html.indexOf(">", lt);
      at = close < 0 ? html.length : close + 1;
      continue;
    }
    at = lt + 1;
  }
  return out;
}

/** The start tag at `lt`, when it carries `data-kit-state`. */
function readTag(html: string, lt: number): KitTag | null {
  const name = /^<[a-zA-Z][^\s/>]*/.exec(html.slice(lt, lt + 64));
  if (!name) return null;
  let pos = lt + name[0].length;
  let group: string | null = null;
  let state = "";
  let hiddenAt: [number, number] | null = null;
  for (;;) {
    while (pos < html.length && /[\s/]/.test(html[pos]!)) pos++;
    if (pos >= html.length) return null;
    if (html[pos] === ">") break;
    ATTR.lastIndex = pos;
    const match = ATTR.exec(html);
    if (!match || match[0].length === 0) {
      pos++;
      continue;
    }
    const attr = match[1]!.toLowerCase();
    const value = decode(match[2] ?? match[3] ?? match[4] ?? "");
    if (attr === "data-kit-state" && group === null) {
      const colon = value.indexOf(":");
      if (colon > 0) {
        group = value.slice(0, colon);
        state = value.slice(colon + 1);
      } else group = "";
    } else if (attr === "hidden" && hiddenAt === null) {
      // Back to the whitespace before it, so taking it out leaves none.
      let from = pos;
      while (from > lt && /\s/.test(html[from - 1]!)) from--;
      hiddenAt = [from, pos + match[0].length];
    }
    pos += match[0].length;
  }
  if (group === null) return null;
  return {
    start: lt,
    end: pos + 1,
    group,
    state,
    hidden: hiddenAt !== null,
    hiddenAt,
  };
}

/** A page's state groups as its HTML shows them. */
export function kitGroupsOfHtml(
  html: string | null | undefined,
): PlanKitGroup[] {
  if (!html) return [];
  const out: PlanKitGroup[] = [];
  const at = new Map<string, PlanKitGroup>();
  for (const tag of kitTags(html)) {
    if (!tag.group) continue;
    let entry = at.get(tag.group);
    if (!entry) {
      if (out.length >= PLAN_KIT_MAX_GROUPS) continue;
      entry = { group: tag.group, states: [], active: "" };
      at.set(tag.group, entry);
      out.push(entry);
    }
    if (
      !entry.states.includes(tag.state) &&
      entry.states.length < PLAN_KIT_MAX_STATES
    )
      entry.states.push(tag.state);
    if (!entry.active && !tag.hidden) entry.active = tag.state;
  }
  return out;
}

/**
 * `html` with groups switched: each `[data-kit-state]` of a group in
 * `states` shown when it is in that state, hidden when not. Nothing else in
 * it changes.
 */
export function applyKitStatesToHtml(
  html: string,
  states: Readonly<Record<string, string>>,
): string {
  const tags = kitTags(html);
  if (!tags.length) return html;
  let out = "";
  let from = 0;
  for (const tag of tags) {
    if (!tag.group || !Object.prototype.hasOwnProperty.call(states, tag.group))
      continue;
    const show = tag.state === states[tag.group];
    if (show === !tag.hidden) continue;
    if (show && tag.hiddenAt) {
      out += html.slice(from, tag.hiddenAt[0]);
      from = tag.hiddenAt[1];
    } else if (!show) {
      const name = /^<[a-zA-Z][^\s/>]*/.exec(
        html.slice(tag.start, tag.start + 64),
      )!;
      const after = tag.start + name[0].length;
      out += `${html.slice(from, after)} hidden`;
      from = after;
    }
  }
  return out + html.slice(from);
}

/** Each `[data-kit-state]` element's `hidden`, in document order: the
 *  `state` part of a twin's `PlanKitStates`. */
export function kitStateHiddenOfHtml(html: string): boolean[] {
  return kitTags(html).map((tag) => tag.hidden);
}
