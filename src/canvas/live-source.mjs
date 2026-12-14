/**
 * `design-kit canvas --live <local-url>` (#30659): the pages
 * design-kit.config.json lists, each at each configured width, framed
 * straight from the app's dev server, so its hot reload shows on every
 * screen at once.
 *
 * The one exception to the canvas's rule that it never frames or asks a
 * private address (framing.mjs): the origin given on the command line, and
 * only it. Each page is a link page the canvas frames without asking the
 * site, and every page whose path would leave that origin (a protocol-
 * relative `//host` path) is left out. Nothing else changes: a `.url` file,
 * a URL given as a page, or one pasted with + Add, is still checked by
 * `checkFraming`, which refuses every loopback and private address, even
 * this origin's.
 */
import { ConfigError } from "../config.mjs";
import { pageCaptures, stateTitle } from "../pages.mjs";
import { gridPlacements } from "./kit-index.mjs";

/** The origin `--live` names: an http(s) URL's, nothing else. */
export function liveOrigin(value) {
  let url;
  try {
    url = new URL(String(value ?? ""));
  } catch {
    throw new ConfigError(
      `--live takes the URL your app's dev server is on, such as http://localhost:3000, not ${JSON.stringify(value)}`,
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new ConfigError(`--live takes an http or https URL, not ${value}`);
  if (url.username || url.password)
    throw new ConfigError("--live takes a URL without a user name or password");
  return url.origin;
}

/**
 * The live pages for `config` (a loaded config with a pages section) on
 * `origin`: `{ pages, skipped }`. A page is `{ key, title, url, viewport,
 * group, placement }`, keyed `live:<name>@<width>` (a state with its own
 * path or query: `live:<name>:<state>@<width>`); `skipped` names the pages
 * whose path leaves the origin.
 */
export function livePages(config, origin) {
  const settings = config?.pages;
  if (!settings?.pages?.length)
    throw new ConfigError(
      `${config?.file ?? "design-kit.config.json"} lists no pages to show live; add a pages section`,
    );
  const pages = [];
  const skipped = [];
  // Each page (and state) at each of its widths, side by side.
  for (const { page, state } of settings.pages.flatMap(pageCaptures)) {
    for (const viewport of settings.widths) {
      if (page.widths && !page.widths.includes(viewport.width)) continue;
      // A state the hooks alone make (no path or query of its own) cannot
      // be shown live: its URL is the page's.
      if (state) {
        const spec = page.states?.[state.name] ?? {};
        const query = spec.query && Object.keys(spec.query).length;
        if (!spec.path && !query) continue;
      }
      const name = state ? `${page.name}:${state.name}` : page.name;
      // A state's path, its query merged in (pageCaptures).
      const path = state?.path ?? page.path;
      let url;
      try {
        url = new URL(path, `${origin}/`);
      } catch {
        url = null;
      }
      if (!url || url.origin !== origin) {
        if (!skipped.some((each) => each.name === name))
          skipped.push({
            name,
            reason: `its path ${path} is not on ${origin}`,
          });
        continue;
      }
      const base = page.title ?? page.name;
      pages.push({
        key: `live:${name}@${viewport.width}`,
        title: `${state ? `${base} · ${stateTitle(state)}` : base} (${viewport.width})`,
        url: url.href,
        viewport: { width: viewport.width, height: viewport.height },
        group: page.group ?? null,
        screen: name,
      });
    }
  }
  // Grouped, as the kit canvas lays its screens out: each group's pages in
  // rows, groups one under another, ungrouped pages last.
  const order = [
    ...pages.filter((page) => page.group),
    ...pages.filter((page) => !page.group),
  ];
  const groupOrder = [...new Set(order.map((page) => page.group ?? ""))];
  order.sort(
    (a, b) =>
      groupOrder.indexOf(a.group ?? "") - groupOrder.indexOf(b.group ?? ""),
  );
  const places = gridPlacements(
    order.map((page) => ({
      key: page.key,
      group: page.group ?? "",
      item: page.screen,
      width: page.viewport.width,
      height: page.viewport.height,
    })),
  );
  return {
    pages: order.map(({ screen: _screen, ...page }) => ({
      ...page,
      placement: places.get(page.key),
    })),
    skipped,
  };
}
