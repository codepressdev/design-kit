# README media

The images and the clip in the package's [README](../../README.md), and the
demo sources they are shot from. Everything on screen is a made-up product,
"Tidepool", a group-trip planner: no real people, data or app.

This folder is not published to npm (`package.json` `files` leaves `docs/`
out). The README links each file by its absolute
`https://raw.githubusercontent.com/codepressdev/design-kit/main/docs/media/…`
URL, so the same Markdown renders on GitHub and on npmjs.com. The files reach
that address when the monorepo change is synced to the public mirror.

| File                                  | What it shows                                                                                                                                                                                   | Shot by                |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `canvas-hero.webp`                    | `design-kit canvas artifacts` on `demo/artifacts`, at Fit, 1600 × 1064 (2× pixels, saved 1800 wide)                                                                                             | `capture.mjs hero`     |
| `canvas-demo.webp`, `canvas-demo.mp4` | The canvas in use: zoom into the desktop mockup, pan, pick the phone page from **Pages**, then the phone page's file is rewritten with `demo/edit/trip-day-phone.html` and redraws; back to Fit | `capture.mjs demo`     |
| `kit-compose.webp`                    | The kit captured from `demo/storybook`: the App Shell story as captured, and `kit.mjs compose --slot main=demo/kit/main.html --show-new`                                                        | `capture.mjs kit`      |
| `canvas-agent.webp`                   | A `canvas_add_page` call (with `demo/agent/invite-phone.html`) sent to `design-kit canvas mcp artifacts`, its answer, and the canvas at the address it gave                                     | `capture.mjs agent`    |
| `send-to-fix.webp`                    | `design-kit annotate` in front of `demo/artifacts/trip-overview.html`, with a pin and a region box, each with a note                                                                            | `capture.mjs annotate` |

`canvas-agent.webp` is not a recording of an agent session: the script plays
the MCP client, and the image shows the request it sent and the server's
answer word for word.

## Re-shooting

From `packages/design-kit`, with Playwright's Chromium
(`npx playwright install chromium`), ffmpeg (with libx264), and libwebp's
`cwebp` and `img2webp` on the PATH:

```bash
pnpm run build:canvas
docs/media/demo/storybook/build.sh           # only for kit; needs network
node docs/media/demo/capture.mjs all         # or hero, demo, kit, agent, annotate
```

The script works on scratch copies under `$TMPDIR` and writes only the files
above. Look at each one before committing it. Keep the animated WebP under
about 3 MB and everything in this folder under 6 MB: binaries stay in the
repository's history for good. The clip is shot frame by frame (each step of a
zoom or pan is one frame at 15 fps, a pause is one frame held), so its size
follows the number of moving frames; `zoom`, `pan` and `glide` in
`capture.mjs` set them.

After a change to the canvas, the kit or the annotator that shows in these
images, re-shoot the affected files. To change what is on the canvas, edit
`demo/artifacts` (its `canvas.json` holds each page's size and place).

## Demo sources

- `demo/artifacts/`: the canvas folder. Two HTML mockups (desktop and phone),
  a React artifact with a recharts chart (`bookings.tsx`), a Mermaid flow, a
  Markdown note and an SVG brand sheet, laid out by `canvas.json`.
- `demo/edit/trip-day-phone.html`: the phone page with one more plan, written
  over the copy's file during the clip.
- `demo/storybook/`: Tidepool's components as a React + Vite Storybook 8.
  `build.sh` builds it into `storybook-static/` from a scratch copy (nothing
  is installed into the repository); `design-kit.config.json` captures it.
- `demo/kit/main.html`: the slot fragment composed into the App Shell story:
  two captured stories as `<kit-snippet>`s and a hand-drawn "Packing list"
  card marked `data-kit-new`.
- `demo/agent/invite-phone.html`: the page the MCP call adds.
