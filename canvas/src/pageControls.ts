/**
 * #33479: which control of a page a tap on its picture was for. A picture is
 * laid out by the browser that made it, and another browser can lay the same
 * page out differently (WebKit 26 rounds a line's height down), so a place on
 * the picture is no place on the live page. The picture lists the page's
 * controls instead: where each was drawn, and what names it. A tap is made on
 * the live page's control of that name, or on none when it is not certain.
 *
 * Framework-free, so `node --test` can assert it.
 */
import type {
  PagePictureControl,
  PagePictureControlName,
} from "./pagePicture.ts";

/** The covered parts one control has at most. */
export const PAGE_CONTROL_MAX_UNDER = 8;

/** What a person can press or type in. */
const CONTROLS =
  "a[href],button,input,select,textarea,summary,label,area[href]," +
  "[role=button],[role=link],[role=tab],[role=switch],[role=checkbox]," +
  "[role=radio],[role=option],[role=menuitem],[role=slider],[onclick]," +
  "[onpointerdown],[onmousedown],[tabindex],[contenteditable],[data-kit-set]," +
  "[data-kit-toggle],[data-kit-after],[data-kit-tab]";

/**
 * Functions for a script that runs in a page, the same ones where the picture
 * is made and in the live page, so both give an element the same name:
 *
 * - `pathOf`, `atPath`: an element by its place among its parents' children,
 *   those that draw nothing left out.
 * - `pageSays()`: a hash of all that is in the page, in order: its text, its
 *   elements with every attribute, what its fields hold and how far its parts
 *   are scrolled. A script can put
 *   one row where another was, and nothing near a button tells for certain
 *   whose it is: a color can be all that differs. `pageSays(typed)` leaves
 *   out what typing in those fields is meant to change: the fields themselves,
 *   and which controls are disabled.
 * - `controlName(el, says)`: its path; `is`, a hash of its kind and all the
 *   page says; and `of`, how many controls the page has. Null for one in a
 *   shadow tree, which has no path.
 * - `controlNamed(name, says)`: the element of that name, or null unless all
 *   of it holds: on a page that says anything else than its picture, none does.
 * - `coveredParts(el, boxes, drawn, onTop)`: the parts of its boxes something
 *   else is drawn over (`drawn`, in document order) or one around it cuts off,
 *   by what is on top there. What cannot be asked counts as covered. Many are
 *   said as one around them.
 */
export const PAGE_CONTROL_SCRIPT = `
  var SKIP = { script: 1, style: 1, link: 1, meta: 1, noscript: 1, template: 1,
    iframe: 1, frame: 1, object: 1, embed: 1, applet: 1, base: 1, title: 1 };
  // node[name] as the browser has it: a form answers for its fields by their
  // names first (<input name="parentElement">).
  function own(node, name) {
    return Reflect.get(Object.getPrototypeOf(node), name, node);
  }
  // node[name](given), as the browser has it; undefined where there is none.
  function callOwn(node, name, given) {
    var method = own(node, name);
    return typeof method === "function" ? method.call(node, given) : undefined;
  }
  function kidsOf(el) {
    var out = [];
    for (var c = own(el, "firstElementChild"); c; c = own(c, "nextElementSibling"))
      if (!SKIP[String(own(c, "localName")).toLowerCase()]) out.push(c);
    return out;
  }
  function pathOf(el) {
    var body = document.body, path = [];
    while (el && el !== body) {
      var up = own(el, "parentElement");
      if (!up) return null;
      var at = kidsOf(up).indexOf(el);
      if (at < 0) return null;
      path.unshift(at);
      el = up;
    }
    return el === body ? path : null;
  }
  function atPath(path) {
    var el = document.body;
    for (var n = 0; el && n < path.length; n++) el = kidsOf(el)[path[n]] || null;
    return el;
  }
  var CONTROLS = ${JSON.stringify(CONTROLS)};
  function hashOf(text) {
    var hash = 5381;
    for (var n = 0; n < text.length; n++)
      hash = (hash * 33 ^ text.charCodeAt(n)) >>> 0;
    return hash.toString(36);
  }
  function pageSays(typed) {
    var out = [], scroller = document.scrollingElement;
    (function read(node) {
      for (var c = own(node, "firstChild"); c; c = own(c, "nextSibling")) {
        if (c.nodeType === 3) out.push(c.data.replace(/\\s+/g, " "));
        if (c.nodeType !== 1) continue;
        var name = String(own(c, "localName")).toLowerCase();
        if (name === "head" || SKIP[name]) continue;
        out.push("<" + name);
        var said = own(c, "attributes"), root = own(c, "shadowRoot");
        if (typed && typed.indexOf(c) >= 0) continue;
        for (var n = 0; n < said.length; n++) {
          var value = said[n].value;
          // The bridge renames it in a figure, and it shows in nothing.
          if (/aria-modal$/.test(said[n].name)) continue;
          if (typed && /^(aria-)?disabled$/.test(said[n].name)) continue;
          // The bridge's own, for two frames after a focus moves.
          if (c === document.body && said[n].name === "style" &&
            !(value = value.replace(/ ?will-change: opacity;$/, ""))) continue;
          out.push(said[n].name + "=" + value);
        }
        if (/^(input|textarea|select)$/.test(name))
          out.push(own(c, "value") + "|" + !!c.checked + !!c.indeterminate);
        if (name === "option" && c.selected) out.push("picked");
        // To the nearest 100 px, as lines may be a little higher in one
        // browser. The page's own scroll is the reader's.
        var at = Math.floor((own(c, "scrollTop") + 63) / 100) + "," +
          Math.floor((own(c, "scrollLeft") + 63) / 100);
        if (c !== scroller && at !== "0,0") out.push(at);
        if (root) read(root);
        read(c);
        out.push(">");
      }
    })(document);
    return hashOf(out.join("\\n"));
  }
  function controlIs(el, says) {
    return hashOf(own(el, "localName") + " " + says);
  }
  function controlCount() { return document.querySelectorAll(CONTROLS).length; }
  function controlName(el, says) {
    var path = pathOf(el);
    return path && path.length <= 64 ?
      { path: path, is: controlIs(el, says || pageSays()), of: controlCount() } : null;
  }
  function controlNamed(name, says) {
    if (!name || !Array.isArray(name.path) || name.path.length > 64 ||
      name.of !== controlCount()) return null;
    var el = atPath(name.path);
    return el && el !== document.body &&
      controlIs(el, says || pageSays()) === name.is ? el : null;
  }
  function coveredParts(el, boxes, drawn, onTop) {
    var under = [];
    // Asks 'is' of what is on top at five places in it. Any will do for what
    // is over it; cut off is all, as one place can be past a round corner.
    function add(x, y, w, h, is, all) {
      if (w < 1 || h < 1 || under.some(function (u) {
        return x >= u[0] && y >= u[1] && x + w <= u[0] + u[2] &&
          y + h <= u[1] + u[3]; })) return;
      for (var p = 0; p < 5; p++)
        if (is(onTop(x + w * [0.5, 0.2, 0.8, 0.2, 0.8][p],
          y + h * [0.5, 0.2, 0.2, 0.8, 0.8][p])) !== !!all) break;
      if (p < 5 !== !!all) under.push([x, y, w, h]);
    }
    function has(a, b) { return own(a, "contains").call(a, b); }
    boxes.forEach(function (b) {
      drawn.forEach(function (one) {
        var by = one.el, o = one.box, right = b[0] + b[2], end = b[1] + b[3];
        if (has(el, by)) return;
        if (!has(by, el)) {
          var x = Math.max(b[0], o[0]), y = Math.max(b[1], o[1]);
          return add(x, y, Math.min(right, o[0] + o[2]) - x,
            Math.min(end, o[1] + o[3]) - y,
            function (on) { return !on || has(by, on); });
        }
        // What is outside of one around it is cut off, unless it shows.
        var cut = function (on) { return !on || !has(el, on); };
        add(b[0], b[1], b[2], Math.min(end, o[1]) - b[1], cut, true);
        add(b[0], b[1], Math.min(right, o[0]) - b[0], b[3], cut, true);
        var low = Math.max(b[1], o[1] + o[3]), far = Math.max(b[0], o[0] + o[2]);
        add(b[0], low, b[2], end - low, cut, true);
        add(far, b[1], right - far, b[3], cut, true);
      });
    });
    if (under.length <= ${PAGE_CONTROL_MAX_UNDER}) return under;
    var left = Math.min.apply(null, under.map(function (u) { return u[0]; })),
      top = Math.min.apply(null, under.map(function (u) { return u[1]; }));
    return [[left, top,
      Math.max.apply(null, under.map(function (u) { return u[0] + u[2]; })) - left,
      Math.max.apply(null, under.map(function (u) { return u[1] + u[3]; })) - top]];
  }`;

/** The boxes one control has at most: a link's lines. */
export const PAGE_CONTROL_MAX_BOXES = 8;

/** A tap on a picture, for the live page to make on the control it was for:
 *  which of its boxes, and where in it, from 0 to 1. */
export interface PageControlTap extends PagePictureControlName {
  box: number;
  boxes: number;
  x: number;
  y: number;
}

/** The most controls a tap is said to have been on: those of overlapping
 *  layers, of which the live page knows the top one. */
const MAX_TAPS = 8;

const within = (inner: readonly number[], outer: readonly number[]) =>
  inner.length > outer.length && outer.every((step, at) => inner[at] === step);

/**
 * The controls a tap at `point`, in the page's CSS px, may be for: those drawn
 * there with nothing over them, without the ones around another of them. None:
 * the tap presses nothing.
 */
export function pictureControlsAt(
  controls: readonly PagePictureControl[],
  point: { x: number; y: number },
): PageControlTap[] {
  // Not its right and lower edges: the browser gives those to what is next.
  const isIn = ([x, y, width, height]: readonly number[]) =>
    point.x >= x! &&
    point.x < x! + width! &&
    point.y >= y! &&
    point.y < y! + height!;
  const hit = controls.flatMap((control) => {
    const box = control.boxes.findIndex(isIn);
    return box < 0 ? [] : [{ control, box }];
  });
  // Nor is one around a covered one pressed for it: that is what was seen
  // only if nothing else is there.
  const inner = hit.filter(
    ({ control }) =>
      !control.under?.some(isIn) &&
      !hit.some((other) => within(other.control.path, control.path)),
  );
  if (inner.length > MAX_TAPS) return [];
  return inner.map(({ control: { path, is, of, boxes }, box }) => {
    const [x, y, width, height] = boxes[box]!;
    return {
      path,
      is,
      of,
      box,
      boxes: boxes.length,
      x: width > 0 ? (point.x - x) / width : 0.5,
      y: height > 0 ? (point.y - y) / height : 0.5,
    };
  });
}
