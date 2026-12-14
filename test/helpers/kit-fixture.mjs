/**
 * A small kit for the kit canvas's tests (#30659): grouped screens at 1280
 * and 390 (home with loading, empty and error states), an ungrouped one, a
 * failed capture, and two Storybook components.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const route = (
  page,
  width,
  { state, group, title, path = `/${page}` } = {},
) => {
  const id = state
    ? `route:${page}:${state}@${width}`
    : `route:${page}@${width}`;
  return {
    id,
    kind: "route",
    title: state ? `${title} · ${state} (${width})` : `${title} (${width})`,
    file: `html/${id.replace(/^route:/, "route--").replace(/:/g, ".")}.html`,
    width,
    height: width > 600 ? 800 : 844,
    bytes: 10,
    slots: ["main"],
    path,
    body_class: "app",
    html_attrs: { lang: "en" },
    body_attrs: { class: "app" },
    ...(group ? { group } : {}),
    ...(state ? { basePage: page, state } : {}),
  };
};

const story = (id, title, width = 1280) => ({
  id: `story:${id}@${width}`,
  kind: "story",
  title,
  file: `html/story--${id}@${width}.html`,
  width,
  height: 800,
  bytes: 10,
});

/** A kit with grouped screens (one with loading/empty/error states), an
 *  ungrouped one, a failed capture and two Storybook components. */
export function makeKit(dir, { sha = "a".repeat(40), homeText = "Home" } = {}) {
  mkdirSync(join(dir, "html"), { recursive: true });
  mkdirSync(join(dir, "css"), { recursive: true });
  const routes = [];
  for (const width of [1280, 390]) {
    routes.push(
      route("home", width, { group: "Core Workspace", title: "Home" }),
    );
    for (const state of ["loading", "empty", "error"])
      routes.push(
        route("home", width, { state, group: "Core Workspace", title: "Home" }),
      );
    routes.push(
      route("settings", width, { group: "Settings", title: "Settings" }),
    );
    routes.push(route("about", width, { title: "About" }));
  }
  for (const row of routes) {
    const text =
      row.basePage === "home"
        ? `Home is ${row.state}`
        : row.id.startsWith("route:home@")
          ? homeText
          : row.title;
    writeFileSync(
      join(dir, row.file),
      `<main data-kit-slot="main" class="screen"><h1 class="title">${text}</h1></main>`,
    );
  }
  writeFileSync(join(dir, "routes.json"), JSON.stringify(routes, null, 2));
  writeFileSync(
    join(dir, "css", "routes.css"),
    ".screen{padding:8px}.title{color:#123}.unused{color:red}",
  );
  const stories = [
    story("primitives-button--default", "Primitives/Button/Default"),
    story("primitives-button--loading", "Primitives/Button/Loading"),
    story("primitives-button--disabled", "Primitives/Button/Disabled"),
    story("shell-rail--default", "Shell/Rail/Default"),
  ];
  for (const row of stories)
    writeFileSync(
      join(dir, row.file),
      `<button class="btn">${row.title}</button>`,
    );
  writeFileSync(join(dir, "index.json"), JSON.stringify(stories, null, 2));
  writeFileSync(join(dir, "css", "stories.css"), ".btn{border:1px solid}");
  writeFileSync(
    join(dir, "gaps.json"),
    JSON.stringify([
      {
        id: "route:billing@1280",
        route: "billing",
        reason: "ready selector never appeared",
      },
    ]),
  );
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({
      kit_version: 1,
      sha,
      built_at: "2026-12-01T00:00:00.000Z",
      counts: { stories: stories.length, routes: routes.length, failed: 1 },
      sources: {
        routes: { pages: ["home", "settings", "about", "billing"] },
      },
    }),
  );
  return dir;
}
