/**
 * #33435: what a mouse's click on a page's still copy was on, in words. Clicks
 * that wait are made one after the other in the hidden page, at the places
 * they were made on the copy, and one of them can move what is there. A later
 * one is made only in a page nothing changed since (`watchUnseen` in
 * planBridge.ts), and only on what says what the person saw there: the same
 * words on it and around it, and of all that say the same, the same one. Else
 * it is dropped.
 *
 * `clickedOn` reads the copy; `CLICKED_ON_SCRIPT` reads the live page, the
 * same way.
 */
import { callOwn, closestOwn, readOwn } from "./domRead.ts";

export interface ClickedOn {
  /** Its kind and its words. */
  own: string;
  /** It is disabled. */
  off: boolean;
  /** Its box, or the one it is the label of, is ticked. */
  ticked: boolean;
  /** The words of what it is in. */
  around: string;
  /** Which it is of all that say the same, and the words of the largest part
   *  of the page that holds no other of them, as its row in a list. */
  which: string;
  /** The words of the smallest part of the page that holds another of them, as
   *  their list: in another order, it is no longer the same one. */
  among: string;
}

const PRESSED =
  "a,button,input,select,textarea,summary,label,[role=button],[role=link]," +
  "[role=tab],[role=switch],[role=checkbox],[role=radio],[role=option]," +
  "[role=menuitem]";
const NAMES = ["type", "aria-label", "title", "placeholder", "alt"];
/** Their words are their value. */
const VALUED = "input[type=button],input[type=submit],input[type=reset]";
/** No words of the page; a textarea's are what is typed. */
const UNSAID = /^(head|script|style|template|noscript|textarea)$/i;
const MOST = 2_000;
/** Of a whole list. */
const MOST_AMONG = 50_000;

function wordsOf(el: Element, most = MOST): string {
  let out = "";
  const read = (node: Node) => {
    for (
      let child = readOwn(node, "firstChild");
      child && out.length < most;
      child = readOwn(child, "nextSibling")
    )
      if (child.nodeType === 3) out += (child as Text).data;
      else if (
        child.nodeType === 1 &&
        !UNSAID.test(readOwn(child as Element, "localName"))
      )
        read(child);
  };
  read(el);
  return out.replace(/\s+/g, " ").trim().slice(0, most);
}

/** An element's name in the page: the copy's box, seen under a short page, is
 *  its `html` too. */
const kindOf = (el: Element) =>
  readOwn(el, "localName")
    .replace(/^cp-twin-box$/, "html")
    .replace(/^cp-page-/, "");

const ownOf = (el: Element) =>
  [
    kindOf(el),
    ...NAMES.map((name) => callOwn(el, "getAttribute", name) ?? ""),
    callOwn(el, "matches", VALUED)
      ? (callOwn(el, "getAttribute", "value") ?? "")
      : "",
    wordsOf(el),
  ].join("|");

const tickedOf = (el: Element) => {
  const box =
    readOwn(el, "localName") === "label"
      ? readOwn(el as HTMLLabelElement, "control")
      : el;
  return !!box && readOwn(box as HTMLInputElement, "checked") === true;
};

const aroundOf = (el: Element) => {
  const up = readOwn(el, "parentElement");
  // Nothing is around the page itself.
  return up && kindOf(el) !== "html" ? wordsOf(up) : "";
};

/** A page nothing changed in keeps the order of its elements, wherever CSS
 *  puts them. */
const whichOf = (el: Element, like: Element[]) => {
  if (like.length < 2) return { which: "", among: "" };
  let row = el;
  let up = readOwn(row, "parentElement");
  while (
    up &&
    !like.some((each) => each !== el && callOwn(up!, "contains", each))
  ) {
    row = up;
    up = readOwn(row, "parentElement");
  }
  return {
    which: `${like.indexOf(el) + 1} of ${like.length}: ${wordsOf(row)}`,
    among: up ? wordsOf(up, MOST_AMONG) : "",
  };
};

export function clickedOn(hit: Element | null): ClickedOn | null {
  if (!hit) return null;
  const el = closestOwn(hit, PRESSED) ?? hit;
  const own = ownOf(el);
  const around = aroundOf(el);
  const root = callOwn(el, "getRootNode") as ShadowRoot;
  // Read once for those that stand side by side: there can be thousands.
  let up: Element | null | undefined;
  let same = false;
  const like = [...root.querySelectorAll(readOwn(el, "localName"))].filter(
    (each) => {
      if (each === el) return true;
      if (ownOf(each) !== own) return false;
      const parent = readOwn(each, "parentElement");
      if (parent !== up) {
        up = parent;
        same = aroundOf(each) === around;
      }
      return same;
    },
  );
  return {
    own,
    off: callOwn(el, "matches", ":disabled"),
    ticked: tickedOf(el),
    around,
    ...whichOf(el, like),
  };
}

/** `clickedOn(hit)` in the live page: `{ own, off, ticked, around, which,
 *  among }`, or null.
 *  With `own` and `callOwn` of `PAGE_CONTROL_SCRIPT`. */
export const CLICKED_ON_SCRIPT = `
  var PRESSED_ON = ${JSON.stringify(PRESSED)};
  function wordsOf(el, most) {
    var out = "";
    most = most || ${MOST};
    (function read(node) {
      for (var c = own(node, "firstChild"); c && out.length < most;
        c = own(c, "nextSibling"))
        if (c.nodeType === 3) out += c.data;
        else if (c.nodeType === 1 && !${UNSAID}.test(own(c, "localName"))) read(c);
    })(el);
    return out.replace(/\\s+/g, " ").trim().slice(0, most);
  }
  function ownOf(el) {
    return [own(el, "localName")].concat(
      ${JSON.stringify(NAMES)}.map(function (name) {
        return callOwn(el, "getAttribute", name) || ""; }),
      [callOwn(el, "matches", ${JSON.stringify(VALUED)}) &&
        callOwn(el, "getAttribute", "value") || "", wordsOf(el)]).join("|");
  }
  function aroundOf(el) {
    var up = own(el, "parentElement");
    return up ? wordsOf(up) : "";
  }
  function whichOf(el, like) {
    if (like.length < 2) return { which: "", among: "" };
    var row = el, up;
    while ((up = own(row, "parentElement")) && !like.some(function (each) {
      return each !== el && callOwn(up, "contains", each); })) row = up;
    return { which: (like.indexOf(el) + 1) + " of " + like.length + ": " + wordsOf(row),
      among: up ? wordsOf(up, ${MOST_AMONG}) : "" };
  }
  function clickedOn(hit) {
    if (!hit) return null;
    var el = callOwn(hit, "closest", PRESSED_ON) || hit;
    var said = ownOf(el), around = aroundOf(el);
    var up, same = false;
    var like = Array.prototype.filter.call(
      document.querySelectorAll(own(el, "localName")), function (each) {
        if (each === el) return true;
        if (ownOf(each) !== said) return false;
        var parent = own(each, "parentElement");
        if (parent !== up) { up = parent; same = aroundOf(each) === around; }
        return same; });
    var box = own(el, "localName") === "label" ? own(el, "control") : el;
    var place = whichOf(el, like);
    return { own: said, off: callOwn(el, "matches", ":disabled"),
      ticked: !!box && own(box, "checked") === true, around: around,
      which: place.which, among: place.among };
  }`;
