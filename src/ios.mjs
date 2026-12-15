/**
 * The pure half of `design-kit capture ios`: a native iOS screen, captured as
 * a simulator screenshot and (with `idb`) its accessibility elements, turned
 * into a `route:` snippet, the "Static Twin" of the screen.
 *
 * The snippet is one `data-kit-slot="main"` element the size of the device's
 * logical viewport (points, not pixels) holding the Retina screenshot, with
 * one transparent, positioned element per accessibility element laid over it
 * (`data-cp-ios-node`): its role, identifier and label as attributes and its
 * label and value as visually hidden text, so `kit find`, text search,
 * element inspection and mockup composition reach a native screen as they
 * reach a web page. Everything it needs is inline: the same function renders
 * a capture and a live tile's snap-back to the same bytes.
 *
 * The simulator, the files and the kit are capture-ios.mjs's.
 */
import {
  byKey,
  kitHtmlFile,
  kitRouteId,
  routeCssFile,
  stateTitle,
} from "./pages.mjs";

/** The stylesheet of an iOS source (`css/routes--ios.css`): the page around
 *  a snippet, which carries its own layout inline. */
export const IOS_ROUTE_CSS =
  "html,body{margin:0;padding:0;overflow:hidden;background:#000}\n";

const escapeText = (value) =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const escapeAttr = (value) => escapeText(value).replace(/"/g, "&quot;");

/** A number for a style or attribute: at most two decimals, no `-0`. */
const num = (value) => {
  const rounded = Math.round(Number(value) * 100) / 100;
  return Object.is(rounded, -0) ? "0" : String(rounded);
};

/** The image's MIME type from its first bytes: PNG, JPEG or WebP. */
export function imageMimeType(buffer) {
  const bytes = Buffer.from(buffer);
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")))
    return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (
    bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
    bytes.subarray(8, 12).toString("latin1") === "WEBP"
  )
    return "image/webp";
  throw new Error("the screenshot is not a PNG, JPEG or WebP image");
}

/** The image as a `data:` URI. */
export function imageDataUri(buffer) {
  return `data:${imageMimeType(buffer)};base64,${Buffer.from(buffer).toString("base64")}`;
}

/** A PNG's pixel size from its header, or null for any other image. */
export function pngSize(buffer) {
  const bytes = Buffer.from(buffer);
  if (bytes.length < 24 || imageMimeType(bytes) !== "image/png") return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/**
 * An iOS accessibility role (`AXButton`, idb's `Button`) as the ARIA role
 * that means the same, or null when none does.
 */
const ARIA_ROLES = {
  button: "button",
  link: "link",
  image: "img",
  statictext: "text",
  heading: "heading",
  header: "heading",
  textfield: "textbox",
  securetextfield: "textbox",
  textview: "textbox",
  searchfield: "searchbox",
  switch: "switch",
  toggle: "switch",
  checkbox: "checkbox",
  slider: "slider",
  tab: "tab",
  tabbar: "tablist",
  tabgroup: "tablist",
  cell: "listitem",
  table: "list",
  collectionview: "list",
  list: "list",
  navigationbar: "navigation",
  toolbar: "toolbar",
  progressindicator: "progressbar",
  activityindicator: "progressbar",
  menu: "menu",
  menuitem: "menuitem",
  alert: "alertdialog",
  picker: "listbox",
  segmentedcontrol: "radiogroup",
};

export function ariaRole(role) {
  const key = String(role ?? "")
    .replace(/^AX/, "")
    .toLowerCase();
  const aria = ARIA_ROLES[key];
  // "text" is not an ARIA role: plain text needs none.
  return aria && aria !== "text" ? aria : null;
}

/** `{{x, y}, {w, h}}`, as idb's `AXFrame` writes a frame. */
const AX_FRAME =
  /^\{\{\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\}\s*,\s*\{\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\}\}$/;

function frameOf(raw) {
  let frame = raw?.frame;
  if (!frame && typeof raw?.AXFrame === "string") {
    const match = AX_FRAME.exec(raw.AXFrame.trim());
    if (match)
      frame = {
        x: Number(match[1]),
        y: Number(match[2]),
        width: Number(match[3]),
        height: Number(match[4]),
      };
  }
  if (!frame || typeof frame !== "object") return null;
  const out = {
    x: Number(frame.x),
    y: Number(frame.y),
    width: Number(frame.width),
    height: Number(frame.height),
  };
  return Object.values(out).every(Number.isFinite) ? out : null;
}

const text = (value) =>
  typeof value === "string" || typeof value === "number"
    ? String(value).trim()
    : "";

/**
 * Accessibility elements as a capture records them, from idb's
 * `ui describe-all --json` (`AXLabel`, `AXValue`, `AXUniqueId`, `role` or
 * `type`, `frame` or `AXFrame`) or already in this shape: `{ role, label,
 * value, identifier, frame: { x, y, width, height } }` in points. Elements
 * with no frame, no size, or nothing to say (no label, value or identifier)
 * are left out; the rest keep their order.
 */
export function normalizeElements(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const frame = frameOf(item);
    if (!frame || frame.width <= 0 || frame.height <= 0) continue;
    const element = {
      role: text(item.role ?? item.type ?? item.AXRole) || "AXElement",
      label: text(item.label ?? item.AXLabel),
      value: text(item.value ?? item.AXValue),
      identifier: text(item.identifier ?? item.AXUniqueId ?? item.AXIdentifier),
      frame,
    };
    if (!element.label && !element.value && !element.identifier) continue;
    out.push(element);
  }
  return out;
}

/**
 * One captured screen as a `route:` snippet (see the file's comment).
 * `imageDataUri` is the screenshot (`imageDataUri(buffer)`), `width` and
 * `height` the device's viewport in points, `elements` its accessibility
 * elements (`normalizeElements`, in points), `theme` its appearance. Pure:
 * the same arguments give the same bytes.
 */
export function renderIosScreenHtml({
  imageDataUri: src,
  width,
  height,
  elements = [],
  theme = "light",
}) {
  if (typeof src !== "string" || !src.startsWith("data:image/"))
    throw new Error("renderIosScreenHtml needs the screenshot as a data URI");
  if (!(width > 0 && height > 0))
    throw new Error(
      "renderIosScreenHtml needs the viewport's width and height",
    );
  const scheme = theme === "dark" ? "dark" : "light";
  const nodes = normalizeElements(elements).map((element, index) => {
    const { x, y, width: w, height: h } = element.frame;
    const aria = ariaRole(element.role);
    const name = element.label || element.identifier || element.value;
    const words = [element.label, element.value]
      .filter((part, at, all) => part && all.indexOf(part) === at)
      .join(" ");
    const attrs = [
      `data-cp-ios-node="${index}"`,
      `data-cp-ios-role="${escapeAttr(element.role)}"`,
      ...(element.identifier
        ? [`data-cp-ios-id="${escapeAttr(element.identifier)}"`]
        : []),
      ...(element.label
        ? [`data-cp-ios-label="${escapeAttr(element.label)}"`]
        : []),
      ...(element.value
        ? [`data-cp-ios-value="${escapeAttr(element.value)}"`]
        : []),
      ...(aria ? [`role="${aria}"`] : []),
      `aria-label="${escapeAttr(name)}"`,
      `style="position:absolute;left:${num(x)}px;top:${num(y)}px;width:${num(w)}px;height:${num(h)}px;margin:0;padding:0;box-sizing:border-box"`,
    ];
    const hidden = words
      ? `<span style="position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap">${escapeText(words)}</span>`
      : "";
    return `<div ${attrs.join(" ")}>${hidden}</div>`;
  });
  return [
    `<div data-kit-slot="main" data-cp-ios-screen="" data-cp-ios-theme="${scheme}" style="position:relative;display:block;width:${num(width)}px;height:${num(height)}px;margin:0;padding:0;overflow:hidden;background:${scheme === "dark" ? "#000" : "#fff"};color-scheme:${scheme}">`,
    `<img src="${escapeAttr(src)}" alt="" width="${num(width)}" height="${num(height)}" draggable="false" style="position:absolute;left:0;top:0;display:block;width:100%;height:100%;object-fit:contain;pointer-events:none;user-select:none">`,
    `<div data-cp-ios-overlay="" style="position:absolute;left:0;top:0;width:100%;height:100%;margin:0;padding:0">`,
    ...nodes,
    "</div>",
    "</div>",
    "",
  ].join("\n");
}

// ── what a configured screen captures ───────────────────────────────────────

/**
 * Each capture of one configured screen: the screen itself (`state` null),
 * then each of its `states` in the config's order. A state without its own
 * `url`, `harnessRoute` or `launchArgs` uses the screen's; `how` is the way
 * the capture reaches it: the harness when one is configured and the target
 * has a route, else its deep link, else a relaunch with its launch arguments.
 */
export function iosTargets(screen, { harnessUrl = null } = {}) {
  const base = {
    url: screen.url ?? null,
    harnessRoute: screen.harnessRoute ?? null,
    launchArgs: screen.launchArgs ?? [],
  };
  const out = [{ screen, state: null, ...base }];
  for (const [name, def] of Object.entries(screen.states ?? {})) {
    const spec = def && typeof def === "object" ? def : {};
    out.push({
      screen,
      state: { name, ...(spec.title ? { title: spec.title } : {}) },
      url: spec.url ?? base.url,
      harnessRoute: spec.harnessRoute ?? base.harnessRoute,
      launchArgs: spec.launchArgs ?? base.launchArgs,
    });
  }
  return out.map((target) => ({
    ...target,
    how:
      harnessUrl && target.harnessRoute
        ? "harness"
        : target.url
          ? "url"
          : "launch",
  }));
}

/** The configured devices a screen is captured on. */
export function screenDevices(screen, devices) {
  return screen.devices?.length
    ? devices.filter((device) => screen.devices.includes(device.name))
    : devices;
}

/**
 * The routes.json row of one capture of a screen on a device in one theme,
 * with its kit file; `ios` carries what a live tile needs to open it again.
 */
export function iosRow({
  screen,
  state = null,
  device,
  theme,
  themed,
  html,
  source,
  bundleId,
  url = null,
}) {
  const id = kitRouteId(screen.name, device.width, state?.name ?? null);
  const file = kitHtmlFile(id);
  return {
    id,
    kind: "route",
    title: state
      ? `${screen.title ?? screen.name} · ${stateTitle(state)} (${device.width})`
      : `${screen.title ?? screen.name} (${device.width})`,
    file:
      themed && theme !== "light"
        ? file.replace(/\.html$/, `.${theme}.html`)
        : file,
    width: device.width,
    height: device.height,
    bytes: Buffer.byteLength(html),
    slots: ["main"],
    source,
    css: routeCssFile(source),
    body_class: "",
    html_attrs: {},
    body_attrs: {},
    ...(screen.group ? { group: screen.group } : {}),
    ...(state ? { basePage: screen.name, state: state.name } : {}),
    ios: {
      bundle_id: bundleId,
      device: device.name,
      ...(url ? { url } : {}),
    },
  };
}

/** The `screen.ios` metadata of `canvas-index.json`, from a screen's rows. */
export function screenIosMeta(own, rows) {
  if (!own?.ios || typeof own.ios.bundle_id !== "string") return null;
  const statesUrls = {};
  for (const row of [...rows].sort(byKey((row) => String(row.id)))) {
    if (row === own || row.width !== own.width || !row.state) continue;
    if (typeof row.ios?.url === "string") statesUrls[row.state] = row.ios.url;
  }
  return {
    bundle_id: own.ios.bundle_id,
    ...(typeof own.ios.device === "string" ? { device: own.ios.device } : {}),
    ...(typeof own.ios.url === "string" ? { url: own.ios.url } : {}),
    ...(Object.keys(statesUrls).length ? { states_urls: statesUrls } : {}),
  };
}
