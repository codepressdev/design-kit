---
name: canvas
description: "Put mockups, screens, flows and diagrams on the person's live canvas (design-kit canvas) instead of leaving them as files to open: write each one as HTML (or JSX, an SVG, an image, Markdown or a URL) into the canvas folder with the design-kit-canvas MCP tools, give it the viewport it was drawn for, and tell the person the address. Use whenever you make something visual for the person to look at: a mockup, a screen, a variant, a comparison, a diagram."
---

# Put your work on the canvas

The person keeps a canvas: a board in their browser of every page in one
folder (usually `./artifacts`), laid out side by side, each in a frame at the
size it was drawn for. A page written into the folder appears on it within a
moment, and the places the person drags pages to are kept in `canvas.json`.

## With the MCP tools (`design-kit-canvas`)

When the `canvas_*` tools are available, use them; they write into the folder
for you and open the canvas if it is not open yet.

1. **Add each piece of work as its own page** with `canvas_add_page`:
   - `title`: what the person will read on the canvas ("Checkout · phone",
     "Pricing · option B"). The file is named after it.
   - Exactly one of `html` (a whole document: `<!doctype html>`, a `<title>`,
     all CSS inline or in `<style>`), `jsx` (a React module whose default
     export is the page; React, `lucide-react`, `recharts` and Tailwind
     classes are available, nothing else), `path` (a file you already wrote)
     or `url`.
   - `viewport`: the size it was drawn for, such as
     `{ "width": 1280, "height": 800 }` for desktop or
     `{ "width": 390, "height": 844 }` for a phone. Without it the canvas
     guesses.
   - Leave `placement` out unless you are laying pages out on purpose (a
     row of variants: the same `y`, `x` steps of the width plus 80).
2. **Change a page in place** with `canvas_update_page` and its `key` (from
   `canvas_add_page`'s answer or `canvas_list_pages`), rather than adding a
   new page for every revision. Add a new page for a real alternative the
   person should compare.
3. **Tell the person the address** the answer ends with
   (`Open http://127.0.0.1:4747/?node=…`), once per batch of work, not after
   every call. If the app shows the canvas inline, say so in one line too.
4. `canvas_list_pages` before you change or remove pages you did not add in
   this session; `canvas_remove_page` only for pages you added or the person
   asked you to remove: it deletes the file.

## Without the tools

Write the files straight into the canvas folder (`./artifacts` unless the
person named another): `name.html`, `name.svg`, `name.md`, images, or a
`name.url` file holding one URL. If the person has `design-kit canvas
./artifacts` running, they appear at once. To set a page's title or size,
edit its entry in `canvas.json` beside them:
`{ "version": 1, "pages": [{ "key": "name.html", "title": "…", "viewport": { "width": 390, "height": 844 } }] }`;
keep every entry and field you did not mean to change.

A composed design-kit mockup goes there in one step:
`design-kit kit compose --frame <id> … --canvas ./artifacts`.

## Rules

- File names: letters, digits and `-`. Never a name Windows keeps for a
  device (`con`, `prn`, `aux`, `nul`, `com1`–`com9`, `lpt1`–`lpt9`, with any
  extension); the tools refuse them.
- Nothing outside the canvas folder: the tools never write there, and neither
  should you for canvas work.
- Each page is self-contained and works offline: no build step, no imports
  from the project, fonts and images inlined or beside the page in the folder.
- Never move the pages the person placed: leave `placement` alone on pages you
  update unless they asked.
