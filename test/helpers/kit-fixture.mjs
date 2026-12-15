/**
 * A small kit for the kit canvas's tests (#30659): grouped screens at 1280
 * and 390 (home with loading, empty and error states), an ungrouped one, a
 * failed capture, and two Storybook components.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import {
  imageDataUri,
  iosRow,
  IOS_ROUTE_CSS,
  renderIosScreenHtml,
} from "../../src/ios.mjs";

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

// ── a native iOS kit (#31100) ───────────────────────────────────────────────

/** A PNG of `width` × `height`: a background, a header band and cards. */
export function makePng(
  width,
  height,
  {
    background = [242, 242, 247],
    accent = [0, 122, 255],
    card = [255, 255, 255],
  } = {},
) {
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) {
      let color = background;
      if (y < 54) color = card;
      else if (y > 120 && y < 260 && x > 16 && x < width - 16) color = card;
      else if (y > 290 && y < 340 && x > 16 && x < width - 16) color = accent;
      else if (y > 370 && y < 560 && x > 16 && x < width - 16) color = card;
      row[1 + x * 3] = color[0];
      row[2 + x * 3] = color[1];
      row[3 + x * 3] = color[2];
    }
    rows.push(row);
  }
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

let crcTable = null;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1)
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export const IOS_DEVICE = { name: "iPhone 16 Pro", width: 393, height: 852 };
export const IOS_BUNDLE = "com.example.wallet";

/**
 * A kit of `count` native iOS screens (`design-kit capture ios`'s rows: an
 * `ios` source, each screen in light and dark, the first with `states`),
 * each a Static Twin of a small PNG with one accessibility element.
 */
export function makeIosKit(
  dir,
  {
    count = 20,
    states = ["loading", "empty", "error"],
    sha = "c".repeat(40),
    groups = ["Core Flows", "Settings"],
  } = {},
) {
  mkdirSync(join(dir, "html"), { recursive: true });
  mkdirSync(join(dir, "css"), { recursive: true });
  const device = IOS_DEVICE;
  const light = imageDataUri(makePng(device.width, device.height));
  const dark = imageDataUri(
    makePng(device.width, device.height, {
      background: [0, 0, 0],
      card: [28, 28, 30],
      accent: [10, 132, 255],
    }),
  );
  const rows = [];
  const names = [];
  for (let i = 1; i <= count; i += 1) {
    const name = `screen-${String(i).padStart(2, "0")}`;
    names.push(name);
    const screen = {
      name,
      title: i === 1 ? "Home Feed" : `Screen ${i}`,
      group: groups[i <= Math.ceil(count / 2) ? 0 : 1] ?? groups[0],
      url: `wallet://${name}`,
    };
    const targets = [null, ...(i === 1 ? states : [])];
    for (const state of targets) {
      const html = (theme) =>
        renderIosScreenHtml({
          imageDataUri: theme === "dark" ? dark : light,
          width: device.width,
          height: device.height,
          theme,
          elements: [
            {
              role: "Button",
              label: state
                ? `${screen.title} ${state}`
                : `Open ${screen.title}`,
              identifier: `${name}.primary`,
              frame: { x: 24, y: 290, width: 345, height: 50 },
            },
          ],
        });
      const row = iosRow({
        screen,
        state: state ? { name: state } : null,
        device,
        theme: "light",
        themed: false,
        html: html("light"),
        source: "ios",
        bundleId: IOS_BUNDLE,
        url: state ? `wallet://${name}?state=${state}` : screen.url,
      });
      const darkFile = row.file.replace(/\.html$/, ".dark.html");
      writeFileSync(join(dir, row.file), html("light"));
      writeFileSync(join(dir, darkFile), html("dark"));
      rows.push({
        ...row,
        theme: "light",
        theme_switch: "capture",
        variants: {
          dark: {
            file: darkFile,
            bytes: Buffer.byteLength(html("dark")),
            slots: ["main"],
            body_class: "",
            html_attrs: {},
            body_attrs: {},
          },
        },
      });
    }
  }
  writeFileSync(join(dir, "routes.json"), JSON.stringify(rows, null, 2));
  writeFileSync(join(dir, "css", "routes--ios.css"), IOS_ROUTE_CSS);
  writeFileSync(join(dir, "index.json"), "[]");
  writeFileSync(join(dir, "gaps.json"), "[]");
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({
      kit_version: 1,
      sha,
      built_at: "2026-12-01T00:00:00.000Z",
      counts: { stories: 0, routes: rows.length, failed: 0 },
      sources: {
        routes: {
          pages: names,
          page_sources: {
            ios: {
              captured: rows.length,
              failed: 0,
              pages: names,
              widths: [device.width],
              themes: ["light", "dark"],
            },
          },
        },
      },
    }),
  );
  return dir;
}
