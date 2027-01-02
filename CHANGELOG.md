# @codepress/design-kit

## 0.40.2

### Patch Changes

- ba5fc28: `design-kit fetch` keeps each kit stored in CodePress in a folder of its own. Before, a downloaded kit was reused for any kit of the same commit, so someone in two organizations that share a repository could get the other organization's kit. The folder is now `$TMPDIR/design-kit-<sha>-<key>`; read it from the printed `path=`. `--out` and the `s3`, `r2` and `github` storage types work as before.

## 0.40.1

### Patch Changes

- 3c62a44: A canvas whose pages are stored in parts shows its first screen sooner. Screens that waited for the same shared file used to be put together and drawn all at once, so nothing appeared until several were done. They now appear one at a time, the one you are looking at first.

  A download that receives nothing for 20 seconds now fails, and the page shows its error, instead of loading for ever. A slow one that keeps arriving is never cut off.

  If you open such pages in your own viewer, `open` takes a `beforeJoin` to wait for, and `createPageTurns` from `@codepress/design-kit/canvas` gives each page its turn.

## 0.40.0

### Minor Changes

- 4eb7c65: `design-kit canvas build --kit` writes a much smaller site: the fonts, styles and images its pages share are stored once, in `parts/`, instead of inside every page. A kit whose pages repeat large fonts went from 13.7 GB to 133 MB. The canvas looks and works the same, downloads each shared file once, and still opens sites built by earlier versions.

  If you link straight to a page, such as `screens/<id>@<width>.html`, add `--complete-pages` to `design-kit canvas build --kit` or `design-kit upload --canvas`: pages are complete HTML files only with that option. The canvas supports Chrome and Edge 111, Safari 16.4, Firefox 115 and newer.

  New exports: `@codepress/design-kit/canvas/parts` opens such pages in your own viewer, and `@codepress/design-kit/canvas/parts/write` writes them. `canvas-index.json` gains `part_files` and `parts`, which the `validateCanvasIndex` of earlier versions refuses.

## 0.39.16

### Patch Changes

- 2846bc5: On the design canvas, a design that reports its size late no longer stays at the old width after you turn the phone or resize the window while the page stays loaded.

## 0.39.15

### Patch Changes

- bbd9f94: When a design's live page shows clearly more than the still copy it rested on, such as one that said "Loading", the canvas says so on `window` (`codepress:interaction-surface`, signal `rest_stale`), as counts and times only. With nothing listening, nothing happens. What the canvas shows does not change.

## 0.39.14

### Patch Changes

- 70ba81d: Composing many pages from one kit is much faster: pages that use the same stylesheets now share the work of reading and preparing them. `design-kit canvas build --kit` gains the most on kits with large stylesheets or fonts. The composed pages are unchanged.

## 0.39.13

### Patch Changes

- 04927ff: A design that shows a loading state first and fills in its content a few seconds later now rests with that content on the canvas, instead of staying on "Loading" until you point at it.

## 0.39.12

### Patch Changes

- dda5d0c: Panning a plan with many large designs is smoother: after drawing a large design, the canvas leaves as much time free before it draws the next one. When a fast pan stops, fewer designs may be drawn at first than before, and the rest follow.

## 0.39.11

### Patch Changes

- 22ec2ba: Designs on the canvas are drawn at the size of the screen they were made for. A desktop or phone screen given only a width is no longer cut to a thin strip or stretched when you zoom out, and a screen composed from the design kit keeps its own width in a narrow pane.

## 0.39.10

### Patch Changes

- 3add51c: A plan with many designs fills the window sooner and from the middle outwards, and a zoom or a pan begun just after opening it is smoother. While the canvas moves, the designs on screen are drawn before any outside it.

## 0.39.9

### Patch Changes

- e8ee144: A button in a design is pressed the first time you click it, also while the canvas is still drawing the other designs.

## 0.39.8

### Patch Changes

- 9102a38: A plan with many designs fills the window sooner when you open it.

## 0.39.7

### Patch Changes

- 8d9ec1a: Click a design on the canvas and go straight on: with a mouse, a design that is not interactive yet becomes so as soon as its page looks finished, without waiting for the rest of it to load. A design you clicked and typed in no longer keeps a dark frame around it.

## 0.39.6

### Patch Changes

- b4abd77: On a phone, going back from Designs to the thread no longer causes a jump in memory use. When you return to Designs, your page, zoom and place are kept, and the design can look slightly less sharp for a moment, until it is interactive again.

## 0.39.5

### Patch Changes

- df49a9f: `PlanCanvasPage.section` groups pages: the canvas arranges each section in a labelled block right of the pages without one, with a heading that shows the whole section. The controller gets `focusSection` and `focusedSection`. Pages without a section keep their places.

## 0.39.4

### Patch Changes

- bafd3a0: On a phone, a tap on a button or a text field of a design works from the moment the design is drawn. Before, a tap in the first instant did nothing.

## 0.39.3

### Patch Changes

- bffaafb: Zooming and panning a canvas of large, detailed designs is smooth with a mouse or trackpad. A design becomes interactive when you rest the pointer on it, click it, reach it with the keyboard or edit it, instead of whenever it is in view. Up to six designs near the view that need it to look right are live without that: ones that embed another page, draw on a canvas, open a dialog or popover by script, or have parts that fade or slide in and stay. A design you typed in or changed stays as you left it while you use up to five others. After that, its text, choices and ticks come back when you return to it, but other changes, such as a drawing or something you dragged, do not. In CodePress App on Linux too, the first click on a design that is not interactive yet arrives in it. A quick double click there opens Edit, as it does in an interactive one. Several quick clicks on such a design all arrive, in order, also on an icon in a button, as long as its page stays as it was. Once anything in it changes, by one of them, by what you type or by itself, those still waiting are not made, except one that puts the cursor in a text field and, after a click on a text field, one on a button that is still the one you saw. A design that loads its content late keeps showing it when you come back, instead of its loading screen. A design you scrolled keeps its place. In a design at rest, logos embedded as SVG images now show and thin outlines are drawn. On a touch screen too, a design at rest keeps its fixed bars and buttons at the edges of its screen when it is scrolled, and fills its screen when its layout uses `height: 100%`. A page that styles its scrollbars keeps its width when it becomes interactive, and a design you reach with the keyboard keeps its focus ring until something in it takes the focus.

## 0.39.2

### Patch Changes

- 4df26cb: Downloading a kit through an HTTPS proxy no longer fails at random with `ECONNRESET`.

## 0.39.1

### Patch Changes

- c9124fc: On a phone's canvas, a text the page sent and emptied stays gone when the person leaves its field, half-composed text reaches the page as it is typed, with its composition events, and a tap on a search field's clear button clears it. A tap on a page that takes longer than 1.5 seconds to load is still made, unless the person moved on. The first tap or click on an SVG icon in a button, a link or a label presses it. A page that was typed in no longer turns white, or keeps a black frame, on an iPhone when another page is tapped. The last move of a pinch on a page is drawn. The note on a page that could not be opened names the page and has a button. A page's `render` gets `inView`, the part of the page on screen, for what it says when it can't be drawn.

## 0.39.0

### Minor Changes

- 7eddd05: Zooming in on a phone canvas now loads one page in full. From 50% zoom, `onHtmlWanted` asks for the HTML of the page in view, and of pages used or changed, while the pages beside it stay sharp pictures. Pages near the view are still drawn from their HTML at a zoom no listed picture is sharp enough for. Of the 3x pictures, only the parts on screen are decoded.

## 0.38.0

### Minor Changes

- 9c5c63f: A canvas on a phone can now go without the HTML of the pages it draws from pictures. `onHtmlWanted` says which of those pages need their HTML, so a host can leave the others unread. A page's `html` can also be lent with `holdPlanPageHtml`, and let go while the canvas is open. Zooming in past 50% builds the page previews one at a time, so the pinch stays smooth. A page that was used but not changed goes back to its picture, and pages with pictures no longer make the browser tab grow when they are panned past again and again. On every touch canvas, with pictures or without, pages far from the view are left out of the document, so the browser's Find on Page does not find their text. A tap on a page's picture says at once that the page is opening and waits up to 15 seconds for it, unless the person moves on; `onReadAgain` lets a host offer another read of a page it could not read.

## 0.37.2

### Patch Changes

- 7896a2b: A design at rest on the canvas always stays inside its card.

## 0.37.1

### Patch Changes

- 360305d: A first tap on a rich text region of a page that is not live leaves the region to its frame again: the keyboard does not type into it until a second tap or a Tab, as before. The caret goes to the end of a rich text region only when its frame already has the focus.

## 0.37.0

### Minor Changes

- 2e2c82a: A canvas page keeps what a person typed or chose in it. When the page is used again after another one, its text fields, selects, checkboxes, radio buttons and rich text hold what they held, and the page's scripts hear the same events as from typing. A new publish or a Reset starts the page fresh. On a touch layout with a mouse, resting the mouse on another page makes that one live unless someone is typing in a text field.

## 0.36.1

### Patch Changes

- 91bfba2: Still copies on the canvas read elements through the browser's own methods. A design with a form whose fields are named like an element's properties (`children`, `remove`) is now drawn at rest like any other design. In WebKit, rich text (an editable region) in a design at rest takes a second tap to type in.

## 0.36.0

### Minor Changes

- 4e6a1c2: On a phone, a canvas can draw its zoomed-out pages from pictures, so memory follows the size of the screen and not the number of pages. Give a page a `picture` with its sizes and a loader. Below 50% the page is drawn from the picture tiles near the view, and tapping, pressing, typing in it or resting a mouse on it makes it live. A page keeps its HTML preview when it has no picture, when its picture does not match its content, width, color scheme or fonts, or when the picture fails to load. On a canvas with pictures, pages far from the view are left out of the document, so the browser's Find on Page does not find their text.

### Patch Changes

- 4e6a1c2: On an iPhone, text in a live canvas page is now drawn at its designed size and no longer grows when the page goes live. This applies to every canvas page and overrides a `-webkit-text-size-adjust` that the page sets on its own `html` or `body`. Typing in a rich text box on a page that is not live yet now works in Safari. On a touch layout, resting a mouse or trackpad pointer on a page makes it live.

## 0.35.1

### Patch Changes

- bc3a319: On a touch screen, a view change queued while the scroll event of the previous view's own scroll was still on its way (a zoom or a move to a page made a frame after another) was put back by that event, and the canvas stayed where the first view had left it. The view that was asked for is now drawn.

## 0.35.0

### Minor Changes

- b4e2eb3: The canvas exports the page picture format: `encodePagePicture`, `parsePagePicture` and `pagePictureForScheme`, with their types. One file holds a page at one size and color scheme, cut into WebP tiles, so a reader can decode only the tiles near the view. The header also has measurements of each font the page uses but does not embed, so a device with other fonts can tell that the live page would look different.

## 0.34.2

### Patch Changes

- e8cafac: Make panning across large interactive plans smoother with a mouse or trackpad. The canvas draws wheel and drag movements once per animation frame, reuses visibility checks for unchanged page snapshots, and keeps state strip listeners attached while the view moves.

## 0.34.1

### Patch Changes

- 831a1e6: `design-kit capture stories` no longer times out on a story that shows a frame sandboxed without `allow-scripts` (a zero-JS `srcdoc` preview, for example), or a frame inside one. Such a frame runs no timer or observer callback, so the capture's wait inside it never answered and the row failed with "page stopped answering after storyRendered". The capture now skips that wait for frames that cannot run scripts: they cannot change after they load, and the host page already waits for the load. The kit output is unchanged for every other story.

## 0.34.0

### Minor Changes

- 6bf60f8: Native replicas for React Native captures. The package ships close web replicas of common native components, drawn with their iOS look in light and dark (and an Android look with `components.replicaPlatform: "android"`): the `react-native-screens` / `@react-navigation/native-stack` header, `BlurView` from `expo-blur` and `@react-native-community/blur`, the segmented control, slider, picker and date/time picker, `react-native-maps` (drawn offline, approximated), and `expo-video` / `react-native-video`; `components.reactNativeReplicas: ["Switch", "ActivityIndicator"]` draws React Native's own Switch and spinner with the iOS look. A replica now also wins over a package's own web build: only the exports with a replica are replaced, so a project that uses none of them builds as before. The new `design-kit replica check <package>/<Export> --reference <png>` renders a replica in headless Chromium, compares it with a simulator screenshot in the page (no image dependency), and writes `.design-kit/replicas/<package>/<Export>.check.json` and a side-by-side PNG; it fails over 8% of pixels differing. `native_stand_ins` rows for replicas gain `source`, `platform` and `check` (the score from an iOS simulator, or `"unchecked"`), and `kit.mjs show` prints them. Each built-in iOS replica except the map is checked against a checked-in iOS simulator screenshot. The setup skill gains a loop that writes, checks and fixes a project's replicas.

## 0.33.0

### Minor Changes

- 47092aa: `design-kit canvas --kit` can turn an iOS screen's card into a live simulator: **▶ Live** (or a double-click) borrows a warm simulator from the CodePress Terminal on this machine, streams it into the card and passes taps, swipes, scrolling, typing and Home to it, following Light/Dark and the Global State. The bar's `Simulators: N/M` pill shows the pool and lists its leases; a simulator an agent holds is never taken, and the card says which tab has it. Stop turns the card back into a Static Twin from the simulator's last picture. `--live-tiles <n>` sets how many cards may be live at once (default 1) and `--no-simulators` turns live tiles off; static exports and shares stay Static Twins.

## 0.32.1

### Patch Changes

- b9e9e49: `design-kit capture stories` uses about a third of the CPU for the same kit. The browser caches the Storybook server's scripts and stylesheets for the run: other hosts and ports are now refused through a proxy that accepts no connection, so no request goes through Node any more. Before the captures, one page reads every story's declared viewport and `designKit.widths` from Storybook's story store, so a story is captured at its own viewport first, and no capture is made only to learn it (the old `discarded` count) or skipped at a width the story leaves out. A story the plan cannot read is planned by its first capture as before. A stylesheet's rules are hashed in the page (SHA-256 of the rules as they are at that capture), and a sheet whose address and rules match one already sent this run is not sent to Node again, so a sheet a story changed at run time is still sent. The output is the same as before. `DESIGN_KIT_PLAN=0` and `DESIGN_KIT_SHEET_CACHE=0` turn the plan and the sheet cache off, and the timings file reports `planned` and `plan_ms`.

## 0.32.0

### Minor Changes

- 0d4334b: Capture React Native components without a web build. When a project depends on `react-native`, `capture components --interactive` renders its components through react-native-web. In a repository with one preview per App, this is decided per App from its own `package.json` (else the root's), so a React Native App under `apps/<slug>` renders through react-native-web and a web App beside it builds as before. react-native-web is found in the project or installed (0.21.3, with npm) into the kit's cache folder (`DESIGN_KIT_CACHE_DIR`, else the OS cache folder). In that build, `react-native` resolves to react-native-web, `.web.*` files win over plain ones, and `__DEV__`, `process.env.NODE_ENV` and `global` are defined. Packages under `node_modules` that ship JSX or Flow are transpiled, a package with a web build is bundled from its browser or ESM build, and a Node built-in it imports is stood in. When the project has neither Vite nor esbuild (a Metro app), the kit installs esbuild 0.27.4 into the same cache folder. A dependency that does not build leaves out only the components that import it, each static-only with the reason. A package with native code and no web entry is never bundled: its functions and constants are inert, and its components render a sized, labelled placeholder. A replica at `.design-kit/replicas/<package>/<Export>.web.tsx` (or in the kit's `src/replicas/`) is used instead of the placeholder. Each component row lists what was stood in under `native_stand_ins: [{ package, export, kind: "placeholder" | "replica" }]`, and `kit.mjs show` prints it. If the install fails, every row stays static-only with the reason, and the rest of the kit is still written. `init` recognises a React Native project without react-native-web (Framework: React Native (no web)) and writes a `components` section at 390×844 and no `pages` block. Projects that do not use `react-native` are unchanged. A failed esbuild preview build no longer ends the process: the build drops its metafile, which esbuild 0.27 could not return for a failed build, so a broken component is left out as intended.

## 0.31.0

### Minor Changes

- 4aaaa52: `capture components` covers every App in a shared App repository. A new `components.maxComponentsPerApp` (default 150) caps each App (`apps/<slug>/`; `packages/ui` and components outside an App count as one), and `maxComponents` is now an overall ceiling (default 5000, the indexer's limit) shared round-robin across Apps when it binds. Each capped App is logged with its count. `--interactive` builds one preview bundle per App under `preview/apps/<slug>/` (and `preview/shared/`), with the App's own `vite.config.*` and the Vite it installs, so its `@/` aliases, `?raw` and `import.meta.glob` resolve as in its own build. It falls back to the shared Vite build, then esbuild, for that App only. An App that still fails marks only its own components `interactive: false` with a reason. A repository with one group keeps a single bundle at `preview/`. With several, a root `preview/index.html` routes `?id=` to the right bundle. `preview_entry` is now relative to `preview/` (`apps/<slug>/index.html?id=…`), the root the preview gateway serves. The smoke check runs each App in its own browser context, four pages at a time. Stylesheets that `@import` packages installed only beside the CLI (Tailwind, fonts) or a workspace package by name now resolve. A new `components.maxPreviewBytes` (default 200 MiB) leaves out the largest App bundles first when `preview/` would pass it.

## 0.30.0

### Minor Changes

- 6b0be3a: Capture Expo apps. `init` recognises an Expo app (`expo` with `expo-router` or `react-native-web`) and proposes pages from its static web export: `startCommand` runs `expo export --platform web` and the new `design-kit serve dist --port 8090` (a zero-dependency static server that answers `<path>`, `<path>.html`, `<path>/index.html`, then `index.html`), `waitUrl` `http://127.0.0.1:8090/`, and 390×844 only. An Expo app without `react-native-web` or `react-dom` gets a message naming what to add and no `pages` section (and nothing written when it has nothing else to capture); the workflow's page capture skips a config without one. react-native-web pages capture with their `data-testid` selectors and every rule inserted up to the ready selector, and sheets from several pages now merge group by group (`[stylesheet-group]`), so a rule one page created late keeps its precedence in the kit's CSS. The frames are the web rendering at phone width: no native iOS or Android chrome and no simulator capture.

## 0.29.1

### Patch Changes

- d42c3fa: Make plan canvas zoom smooth again (#30796): off a touch screen, a ⌘/Ctrl-wheel or trackpad pinch zoom is drawn on the canvas's transform once per animation frame and committed to React once it settles (150 ms with no more zoom, or at once on any other input), instead of re-rendering every page and toolbar on each wheel event. `usePanZoomInput` takes optional `view`, `heldZoom`, `onZoomDraw` and `zoomOutgrows` and returns `zooming` and `commitZoom`; `usePanZoomView`'s controller gains `heldZoom`, and its `update` commits a held zoom before it runs; `ZOOM_SETTLE_MS` is exported.

## 0.29.0

### Minor Changes

- e2317c2: Add route-time React component extraction (`capture pages`) and a zero-Storybook stateful JS preview bundler (`capture components --interactive`).
  - Extract rendered PascalCase React component DOM (`html/component--<slug>@<width>.html`) and sanitized runtime fiber props (redacting sensitive keys, stripping functions to `{"__cpFn":"<name>"}`, dropping DOM nodes, React elements, and circular references, and enforcing depth and byte caps) during `capture pages`.
  - Add `design-kit capture components --interactive` to discover source components and CSF 3 `*.stories.*` files with zero Storybook dependencies, compile a standalone stateful React preview bundle under `preview/` via Vite or an esbuild fallback (with lightweight shims for Next.js and SDK modules), and Playwright smoke-check every entry so context-coupled components degrade cleanly to `interactive: false` while preserving their static HTML capture.
  - Emit unified `components.json` (`schema_version: 1`), add optional `components` config schema support and `design-kit init` scaffolding, and extend `kit.mjs` `find`, `show`, `compose`, and `info` to support `component:*` rows backwards-compatibly.

## 0.28.0

### Minor Changes

- 42329de: The whole app on one canvas. A page in the config can name its `group` and capture its other `states` (`loading`, `empty`, `error`, or any name), each with its own `path`, `query`, `ready` and `hook` (passed to `hooks.page` as `info.state`); a state's row is `route:<name>:<state>@<width>` with `basePage` and `state`, and the kit stays `kit_version: 1`. `design-kit canvas --kit [kit-dir]` (or `design-kit kit canvas`) lays the kit out by group, each screen at every width, with a Components tab for the Storybook stories, a width filter, search, Light / Dark, and a Global State switch (Default, Loading, Empty, Error) that flips every screen that has the state at once; with no folder it fetches the newest kit from the configured store, and it reloads only the changed screens, zoom and pan kept, when the kit's `manifest.json` changes or `--poll <seconds>` finds a newer kit. `design-kit canvas build --kit --out <folder>` writes the same canvas as a static site with a versioned `canvas-index.json` (schema `@codepress/design-kit/canvas-index.schema.json`; `buildCanvasIndex` and `validateCanvasIndex` are exported). `init --pages` adds a GitHub Pages deploy of it, `design-kit upload --canvas` (or `storage.canvas: true`) publishes it to `<prefix>/<branch>/canvas/` in an S3 or R2 bucket, and `init` scaffolds a `group` and a starter for `states`. `design-kit canvas --live <local-url>` frames the configured pages and states straight from your dev server at each width; only that origin is framed, and `.url` files, URLs given and **+ Add** still never frame a loopback or private address.

## 0.27.4

### Patch Changes

- bbd5246: Reserve horizontal side-toolbar gutters (`CANVAS_TOOLBAR_GUTTER = 96` on top of `CANVAS_GAP = 48`) and Fit/focus right room (`insetRight` / `toolbarRightReserve`) for plan canvas pages with actions, slim desktop toolbar buttons to 24 px (`30 × 78 px` at 100%) with smooth zoom-proportional scaling (`toolbarScale`, down to `~20 × 52 px` at 25%), fold touch toolbars below 50% to a single compact outside `⋯` button, and eliminate `"inside"` design overlap in favor of two-sided clearance checks and `"outside-hover"` reveal on hover, keyboard focus, editing, or active touch tap.

## 0.27.3

### Patch Changes

- 5fadf71: Pass `loading` on queued pages and keep `PlanCanvasPage.key` stable across fetch arrival and presigned URL query rotation across `HtmlPlanView`, `SharedPlanCanvas`, and the standalone `@codepress/design-kit` viewer, and apply `planPagePaper` to both twins and iframes in `HtmlPlanView` (removing hardcoded `bg-white`).

## 0.27.2

### Patch Changes

- 553d38c: Keep desktop Static Twins painted across CSS transform pans and zooms (moving `content-visibility: auto` to touch screens only), retain already-mounted desktop twins in a bounded LRU cache (`PLAN_DESKTOP_TWIN_CAP = 16`) while keeping 4-per-frame mount pacing (`PLAN_TWINS_PER_FRAME = 4`), add an additive `loading?: boolean` prop on `PlanCanvasPage` so queued pages render `PendingPage` inside the twin engine, and eliminate twin-to-live and live-to-twin flashes with a 120 ms hover-intent debounce (`PLAN_HOVER_PROMOTE_MS`), load-gated reveal with a safety fallback timer, a 2-rAF twin cover overlap, and zero Shadow DOM teardown when evicting un-interacted live frames.

## 0.27.1

### Patch Changes

- 7ff85b3: Inactive design-kit pages and embedded kit figures on a plan canvas are styled again. A page's stylesheet was dropped whenever its CSS held text that looks like a tag, which every Tailwind v4 stylesheet does (`@property … { syntax: "<length>" }`), as do `data:` SVG images and comments such as `/* <div> */`, so inactive pages showed raw blue links and unstyled icons. A page's own `<style>` now keeps its full CSS in its Static Twin, in a kit figure, and when the design kit composes a page; a `<style>` inside an SVG or MathML element that holds markup is still dropped.

## 0.27.0

### Minor Changes

- 61431f6: Clickable mockups do much more with no script of your own. `data-kit-set` takes several space-separated pairs and switches several groups in one click. `data-kit-open` and `data-kit-close` only show or only hide a dialog, drawer or toast (Esc, an outside click or a click on its backdrop closes what was opened). `data-kit-reset` puts the page back as it loaded, or only the groups it names. A `<form>` with `data-kit-submit` never reloads: valid, it switches to those states; with an empty required field, to its `data-kit-invalid` state. `data-kit-bind` mirrors a field into `[data-kit-text]` and shows `[data-kit-when]` / `[data-kit-when-empty]`, and `data-kit-filter` filters a list's `[data-kit-item]` rows as you type, showing `[data-kit-empty]` when none match. Nothing changes at load, so `figure --page` and Static Twins draw the page as written. On the plan canvas, a page's `data-kit-state` groups show as state pills and Reset at the end of its label, switching its live frame and its Static Twin; the page's bridge says its groups (`cp-plan-kit-states`) and takes `cp-plan-set-kit-state` and `cp-plan-reset-kit-state`, and the page has `window.__designKitRuntime`. The generated `design-kit` skill teaches all of it.

## 0.26.15

### Patch Changes

- 7167363: Clicking a link inside a live plan page, or tapping a page's preview over one, no longer takes the page away from the plan. Captured app pages keep their real links (such as "/dashboard/…" in a sidebar); following one used to replace the page with Terminal's "Browser origin is not allowed for local control" error, or with an unrelated screen on a shared plan. Links to other plan pages still move the canvas to that page, links to a spot on the same page still scroll to it, and buttons and links that switch a mockup's state still switch it. Forms in a plan page no longer navigate it either.

## 0.26.14

### Patch Changes

- 77bcb77: Plan canvas: a design whose Static Twin has not drawn yet is no longer a bare box in the canvas's background colour (black in a dark theme). It shows its title (cut with an ellipsis when long), "Drawing…" and skeleton rows, at the screen's size whatever the zoom, on a paper a step off the background. Its twin fades in over it in 150 ms, or at once when the person asks for reduced motion. With a mouse or trackpad, twins of designs just panned past stay drawn until they are two viewports away; touch screens keep their windows as before.

## 0.26.13

### Patch Changes

- 35af25b: Report active story IDs and viewport widths to the CI watchdog when DESIGN_KIT_PROGRESS_FILE is set.

## 0.26.12

### Patch Changes

- ffb23b4: On a touch screen, the canvas's frame layer marks the hidden frame it uses to draw a design's scripts into its Static Twin (`data-baking`), so it can be counted apart from the live designs.
- ffb23b4: Plan canvas: on a touch screen, a live design no longer keeps a stale strip of iOS's focus ring under a field after the keyboard's next, previous and Done. The bridge nudges the page to redraw when the focus leaves a field, and leaves the page's own styles as they were.
- ffb23b4: Canvas page labels fit at low zoom. In a narrow label (a phone page at 25%, say), the Linked chip a `?node=` link puts on its page is its link icon, never a cut-off word; screen readers still hear "Linked", and its tooltip says what it marks. A label now sits clear of its page's ring, and where rows are close together at low zoom it keeps to the room above its page, its actions held to its line's height, so the selected page's ring never covers the label of the page below it.
- ffb23b4: Plan canvas: a Static Twin away from the screen is no longer drawn (`content-visibility: auto`), so a canvas of chart-heavy designs holds far less memory on a phone. Twins on and near the screen draw exactly as before, and a twin tapped the moment it comes into view still takes the tap on its field. A DOM the page says while the bridge's focus-ring repaint is on never carries its temporary `will-change` into the twin. A twin reads an SVG's self-closing slash as the HTML parser does, also after a valueless attribute and not when a space follows it.
- ffb23b4: On a touch screen the plan canvas keeps one design live at a time, not two (the last one tapped, or else the one in view); every other page is drawn as its Static Twin. A page being edited stays live beside it, so a tap on another page still makes that page live. On an iPhone-sized Simulator this keeps a ten-page plan at 25% under 600 MB.

## 0.26.11

### Patch Changes

- 398c2ae: Plan canvas: a live page frame draws what its Static Twin does. A design that may be dark (a `color-scheme` meta or a root `color-scheme` rule taking `dark`, including `light dark`, `html.dark` or one in a media query) and paints no background no longer turns white text on white paper when it goes live on a dark canvas: its frame is drawn on the page box's own colour (`--cpc-background`), the one its twin shows through, so the browser draws the page's own backdrop exactly where the twin does and its light words keep the twin's weight (a transparent frame drew them heavier). Light, plain and URL-only frames keep their white paper, and a twin is drawn on its frame's paper, so a plain design reads black on white as a twin too on a host whose dark theme sets no `color-scheme`. The new `planPagePaper(html)` export in `@codepress/design-kit/canvas` returns the style a host gives the frame.

## 0.26.10

### Patch Changes

- b3310b5: Plan canvas: a Static Twin draws the backdrop its live frame does. A design that paints no background of its own, in a scheme other than the canvas's (a plain design on a dark canvas, or a dark one on a light canvas), now shows its scheme's own canvas colour behind it, as the frame does, instead of the page box's; the twin follows when the page's theme changes. A `color-scheme` meta that CSS would refuse (commas, `normal` with other words, a misplaced `only`) is read as no scheme, as the browser reads it.

## 0.26.9

### Patch Changes

- 3ab98cb: Plan canvas: a Static Twin starts from a new frame's defaults instead of the page around it: a light scheme (or the one its `color-scheme` meta names), the scheme's text colour and the browser's own font. A design that sets no colour of its own no longer draws its twin with the canvas's dark scheme, grey text or font, beside a live frame drawn black on white.

## 0.26.8

### Patch Changes

- dd8340e: A Static Twin draws an inline SVG's shapes as the live page does: self-closed elements such as `<rect/>` and `<path/>` stay self-closed in the twin, so each shape draws beside the others instead of being nested, unseen, inside the first.

## 0.26.7

### Patch Changes

- b129c6b: A plan canvas with a few large design pages no longer freezes the app when an accessibility client is running (Grammarly, Magnet, Raycast, a password manager, VoiceOver).
  - `figure --page` no longer leaves a live `aria-modal` in a figure. A figure is a picture (`role="img"`), so a modal dialog drawn in it had no accessible content, and WebKit then searched for a modal again for every object an accessibility client read: with a few such pages on a canvas, seconds of frozen main thread at a time. The attribute is written `data-kit-aria-modal`, and the figure's style sheet selects that name, so the figure looks exactly as before.
  - The plan bridge does the same in pages made with an earlier kit: inside a kit figure, `aria-modal` is renamed as the page loads.
  - Each page box on a plan canvas is one tab stop named by its title (`role="group"`), and the next Tab enters its frame. A page reached by the keyboard shows a ring around it at the same width on screen at any zoom.

## 0.26.6

### Patch Changes

- 6b26679: A pinch, or the rest of a wheel or trackpad pan, that crosses a live design on the plan canvas moves the canvas again instead of going into the design. Since Static Twins, a live frame shown over its twin set its own pointer style, which overrode the canvas's rule that keeps frames from taking a gesture already under way.

## 0.26.5

### Patch Changes

- 802e944: `design-kit canvas` now draws a folder of many pages without running them all at once. Each page it has read is drawn as a Static Twin unless it is one of the few live designs (at most six with a mouse, one or two on a touch screen), so a folder of 50 `.html`, `.jsx`, `.mmd` and `.md` pages keeps a handful of frames running while every page in view stays drawn. JSX and Mermaid pages are rendered once in the background and drawn from what they show.
  - The viewer reads at most six page documents at a time: the page a `?node=` link opened, the page shown from the Pages menu and the page in view first, then the pages around them. A page you jump to is read next. A file saved on disk is read before every other page, and its twin is drawn anew as soon as its new version arrives.
  - Link pages, and pages still loading or that failed to load, are drawn as before.
  - New exports: `createPlanFetchQueue`, `planFetchRanks` and `PLAN_FETCH_CONCURRENCY`, the bounded, view-first queue the viewer reads its pages with.

- c032425: `PlanCanvas`: in Safari and every iOS browser (WebKit), the first tap on a text field in a design drawn as a Static Twin now focuses that field and takes typing, with no second tap. The twin's own copy of the field takes the focus inside the tap, so the on-screen keyboard can open. Once the live frame is shown, that copy sits over the frame's field, seen through a hole cut in the frame, and forwards each value, caret and committed composition over the bridge. The frame's field takes them as typing and dispatches `input`, and `change` when the proxy ends. Blur, Enter, a pan or pinch, eviction, the field going away or the frame failing to load all end the proxy and close the hole with no visible change. The new bridge messages are additive (`cp-plan-proxy-begin`, `-input`, `-end`, and back `-ready`, `-sync`, `-missing`, `-used`): a page with an older bridge never answers, and the canvas falls back to the second tap. Chromium keeps its direct focus.

## 0.26.4

### Patch Changes

- 24b3562: `PlanCanvas` can draw designs as Static Twins: give a page its `html` and, unless it is one of the few live designs, it is drawn as a script-free copy in a shadow root instead of a live iframe. A canvas of many designs then keeps only a handful of frames running (at most six with a mouse, one or two on a touch screen) while every design in view stays fully drawn, never "Tap to load".
  - The live designs are the ones you are reaching for: pinned (`pinnedLive`), under or near the pointer, focused or recently clicked, else nearest the centre. Nothing changes while you pan, scroll or pinch. A design you used in the last ten seconds is only let go for one you reach for since.
  - Tapping a twin makes it live and replays the tap in its frame, so the first tap works. A `#cp-page:` link in a twin shows its page at once. A frame that is let go keeps what it showed (inputs, opened panels, scroll) as its twin and gets that state back when it is live again.
  - A twin looks the same as its live frame. `@media` queries and `vw`/`vh` units follow the design's own viewport, `:root`, `html` and `body` rules apply, `position: fixed` stays inside the card, and animation is off. Identical CSS shares one constructed stylesheet.
  - Twins are inert. Scripts, frames, embeds, event handlers and `javascript:` URLs are removed. A design with a script it would run (inline or `src`) is rendered once, in one hidden frame at a time, nearest the view first, and its twin is drawn from what it shows once loaded, so rows or content its scripts add are there before it is ever live. Until then its twin is drawn from its HTML.
  - New exports: `ShadowTwin` (from `canvas/react`), the twin compiler (`compileTwin`, `isScriptRenderedHtml` and others), the live-pool helpers (`selectLivePool`, `twinWindow`, `PLAN_DESKTOP_LIVE_POOL`) and the bridge messages `planCapture`, `planRestore` and `planReplayTap`. `isScriptRenderedHtml` also says `runsScripts`, and a `PlanDomSnapshot` says whether it was `settled` (taken once the page had loaded and gone quiet). `PlanCanvas` takes `desktopLivePool`.

  Pages that omit `html` behave exactly as before. A page given `html: null` behaves as before too until its live frame has sent its DOM. From then on it is drawn as a twin of that DOM whenever it is not live.

## 0.26.3

### Patch Changes

- 0b3dd60: `design-kit capture stories` now captures every story that timed out once more after the main pass, in a new browser with fewer pages at once (`DESIGN_KIT_RETRY_CONCURRENCY`, default half the cores), twice the time budget per capture (`DESIGN_KIT_RETRY_TIMEOUT_MS`) and the same settle rules. Heavy stories that missed their budget on a busy machine now render instead of becoming gaps. Only the timed-out widths run again: a story that threw or a width the story leaves out is not retried. A row that fails again stays a `timeout` gap with a new `attempts: 2` field. `DESIGN_KIT_RETRY_UNTIL` (Unix seconds) bounds the retry: it starts a story only when its timed-out rows can end by then and stops waiting when it comes; the rows of a story it did not start or finish stay gaps, with a log line saying how many and why. The log and the timings file report the retry's rows, rows tried, recoveries, lanes and seconds.

## 0.26.2

### Patch Changes

- 4b7ec35: The README now leads with both halves of the package: capturing your UI as a kit, and putting any agent's artifacts on a canvas. A quick start gives the two canvas commands, the file types the canvas shows and the one line that adds its MCP server to Claude Code. The package's own tests run on Node 20 again, and its CI on GitHub now runs the canvas on Linux, macOS and Windows with Node 20 and 22, installing the packed package into an empty project and running `design-kit canvas`, `canvas build` and `canvas mcp` from it.

## 0.26.1

### Patch Changes

- cf152cf: JSX and TSX pages now render in the canvas's MCP App, the inline canvas apps such as Claude's desktop app show in the conversation, where they used to fail. `design-kit canvas build` and the App compile each JSX page in Node and put its code in the page as a script, so the page runs under a Content-Security-Policy that does not allow eval. A syntax error and an unsupported import still show their cards there. The JSX compiler ships prebuilt in the package, so it still has no runtime dependencies. The live `design-kit canvas` is unchanged.

## 0.26.0

### Minor Changes

- 2044111: Share a local canvas with your team: **Share with your team** in `design-kit canvas` signs you in to CodePress in the browser (a new account gets a workspace), uploads the pages, and copies a team-only link, with an Invite box beside it. Sharing again updates the same link, kept in `canvas.json` as `share`. `design-kit canvas share` does the same from the terminal, the MCP tool `canvas_share` does it for an agent, and `design-kit canvas logout` forgets the sign-in, which is kept in your user config folder and never in the project. The bar's "+N" kinds chip (and "N kinds" when no chip fits) now opens a list of the hidden kinds by click, tap or keyboard.

## 0.25.0

### Minor Changes

- 0b12e08: New `design-kit canvas mcp [folder]`: an MCP server (stdio, no dependencies) that lets Claude Code, Codex, Cursor and other agents put pages on the canvas with `canvas_add_page` (HTML, JSX, a file or a URL), `canvas_update_page`, `canvas_list_pages`, `canvas_remove_page` and `canvas_show`. The first call opens the canvas on 127.0.0.1 if none is open on the folder, every session on a folder shares one viewer, and every answer gives the address. In apps that show MCP Apps, the canvas also shows in the conversation. `design-kit kit compose --canvas <folder>` writes a composed page into a canvas folder with the frame's size. File names never leave the folder, and names Windows keeps for devices (`nul.html`) are refused with why, also for files dropped on the canvas. The canvas no longer reads its folder again for changes under `node_modules`, `.git` or dot-folders. The package ships a `canvas` agent skill.

## 0.24.1

### Patch Changes

- 10b208f: `design-kit canvas` and `design-kit canvas build` never check a private address when they ask whether a URL page may be framed. A host, or a redirect's host, that resolves to a loopback, private, link-local, unspecified or carrier-grade NAT address (IPv4-mapped IPv6 included) is not asked, and its page is a link card with Open in browser; a local dev server's URL is a card too. Redirects are followed by hand, at most five, each hop checked, and each request connects to the address that was checked.

## 0.24.0

### Minor Changes

- 568c45a: `design-kit canvas` shows Claude-style React artifacts, Mermaid diagrams and framed URLs. A `.jsx` or `.tsx` file with a default-exported component renders offline in its sandboxed frame, with React, react-dom, lucide-react, recharts and Tailwind classes bundled in the package; an import of anything else is an "Unsupported import" card naming it, and a syntax error is a card with its line. A `.mmd` file is drawn with the bundled Mermaid. A URL page is framed when its site allows framing, and is otherwise a link card with Open in browser; a claude.ai artifact link says to save or paste the artifact's code instead. **+ Add → Paste code** saves pasted HTML, JSX or Mermaid as a new file in the folder. `design-kit canvas build` puts each runtime in the exported file once. The runtimes load only in the pages that use them, from the local server, never from a CDN.

## 0.23.0

### Minor Changes

- 25f564c: New `design-kit canvas [paths|urls…]` command: a live canvas of a folder's pages (HTML, SVG, images, Markdown, `.url` files and URLs) at http://127.0.0.1:4747. Pages reload as their files change, and a page dragged by its label keeps its place in `canvas.json`. Files dropped on the canvas are added to the folder. `design-kit canvas build --out canvas.html` writes the whole canvas as one HTML file that opens offline. The server listens on 127.0.0.1 only, serves nothing outside the folders you name, and runs every page in a sandboxed frame. The viewer comes prebuilt, so the package still has no runtime dependencies.

## 0.22.0

### Minor Changes

- 1cbc3a4: The design kit now ships the canvas CodePress draws its plan and share pages on. `@codepress/design-kit/canvas` has the canvas model and the page bridge, with no React. `@codepress/design-kit/canvas/react` has the `PlanCanvas` component and its pan and zoom hooks. `@codepress/design-kit/canvas/canvas.css` is the stylesheet: its classes start with `cpc-` and its colours come from `--cpc-*` CSS variables you can set to match your theme. React 18 or 19 is an optional peer dependency, needed only for the component. The package still has no runtime dependencies, and nothing else in it changes.

## 0.21.0

### Minor Changes

- 41e8bec: `mountAnnotator` from `@codepress/design-kit/annotate` takes a new `listTargets` option. When a host passes it (along with `onSubmit`), a ▾ button sits next to Send to Fix. It opens a menu, titled "Send N marks to", of places the host can send the marks: `new` rows first, then projects and chats in the order the host gave. The menu has a filter, works with the arrow keys and Enter, and Escape closes only the menu. Picking a row sends the marks at once, calling `onSubmit(packet, { target })`. The optional `searchTargets(query, { signal })` finds targets beyond the listed ones: after 250 ms without typing it runs one search, cancels the previous request through the abort signal, and ignores answers for older queries. `getState()` reports `menuOpen` and `targets`, and the controller adds `openTargets()`, `closeTargets()` and `submitTo(id)`, so a popped-out toolbar can mirror the menu. A host that does not pass `listTargets` sees no change: Send to Fix still calls `onSubmit(packet)` with the packet alone.

## 0.20.1

### Patch Changes

- c5c2e64: `capture stories` captures a story at the viewport its `globals.viewport` names (the story's own globals, then the project's `initialGlobals`), the form Storybook 9 and later use and the only one Storybook 11 keeps. A story that sets only `parameters.viewport.defaultViewport`, as Storybook 7 and 8 builds do, is captured exactly as before. When both are set, the globals win. A viewport name that is neither built in nor one of the story's custom viewports is still captured at the default size, now with a warning in the log.

## 0.20.0

### Minor Changes

- 6e9da2d: `capture pages` can capture every page in each colour scheme (`pages.themes`, such as `["light", "dark"]`), recording each page's dark capture as a variant of its row. `kit compose --theme` then picks the capture in that theme instead of toggling the theme class, so an app that writes its palette inline is never composed half light and half dark. A frame with no capture in the asked theme is composed as captured, with one warning on stderr and exit 0. Frames of a source that captures one theme, and compose without `--theme`, are unchanged.

## 0.19.2

### Patch Changes

- 6a0a630: Spaces typed in an annotation note stay in the note again while the Plans canvas is on screen. Before, the canvas took each space as "Space + drag to pan", so "fix the button" was saved as "fixthebutton". Space pressed on the canvas itself still pans.

## 0.19.1

### Patch Changes

- 8add835: Improve mobile and touch UX for `@codepress/design-kit/annotate`: add a red Annotate-mode perimeter ring and 1-tap `Annotating · Tap to Browse` exit pill, allow vertical touch scrolling in Pin mode (`touch-action: pan-y` and ignore touch drags >12px), condense the mobile dock into a thumb-friendly 2-row bar (collapsing to 1 row in Browse mode) with 28px touch markers, and render the note input as a `visualViewport`-aware mobile sheet with a 16px textarea font and `focus({ preventScroll: true })` to avoid iOS Safari auto-zoom and keyboard overlap.

## 0.19.0

### Minor Changes

- df1e471: Screen annotator: "Open run ↗" after Send to Fix now opens the run. The link is always an absolute address (a relative run URL resolves against the host page, or the new `runUrlBase` option, never a popped-out toolbar's blank window), and the new `onOpenRun(url)` option lets a host route it itself; without one it opens in a new tab from the host page. In CodePress Terminal the link opens the Orchestrator project or chat inside Terminal, also from the native pop-out toolbar, which now shows an "Open run ↗" button. The toolbar also gains Undo and Redo buttons, with Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z and Ctrl+Y while the annotator is open (left alone in text fields, terminals and code editors). History covers adding, removing, editing notes and clearing, keeps 100 steps for the page session, and ends when Send to Fix succeeds. The controller adds `undo()`, `redo()`, `canUndo()`, `canRedo()` and `openRun()`, and its state adds `toastUrl`, `canUndo` and `canRedo`.

## 0.18.0

### Minor Changes

- e7e9f3a: Add Vite dev plugin (`@codepress/design-kit/vite`), Next.js route/script helper (`@codepress/design-kit/next`), and zero-code `design-kit annotate` CLI proxy for live in-app annotation and local agent auto-fix.
  - Injects `<design-kit-annotator>` in dev mode only (zero bytes in production `vite build` output unless both `enabled` and a remote `endpoint` are explicitly configured).
  - Mounts a loopback `/__design-kit/fix` receiver guarded by a per-server random `X-Design-Kit-Token`, `Origin` verification, 8 MB body cap, and path-traversal checks.
  - Writes `.design-kit/redlines/<timestamp>/packet.md`, `packet.json`, and `step-*.png`, updates `.design-kit/redlines/latest.md`, ensures `/.design-kit/redlines/` is in `.gitignore`, and optionally spawns `claude`, `codex`, `agy`, or a custom argv command asynchronously without shell interpolation.
  - Documents live annotation and multi-step `.design-kit/redlines/` fixing in `README.md`, the installed `design-kit` skill, and `design-kit-setup`.

## 0.17.0

### Minor Changes

- aed63e5: Add `@codepress/design-kit/annotate`, a zero-dependency closed Shadow-DOM live-app annotation overlay (`<design-kit-annotator>`) and Redline Context Packet contract:
  - **Browse ↔ Annotate workflow**: zero capture-phase pointer or keyboard interception in `Browse` or collapsed states so native clicks, modals, forms, and client routing work uninterrupted while queued redlines persist in `sessionStorage` across same-origin reloads.
  - **Annotation tools & immediate per-step snapshots**: Pin, Region Box (with pairwise overlap px calculation), Move Arrow (`from` → `to`), and Freehand stroke with per-item notes, composited viewport callout PNGs (`<= 1 MiB` with cross-origin image placeholders), sanitized routes, viewport/theme metadata, framework source hints (React `_debugSource` / `_debugStack` with 250 ms same-origin `.map` resolution, Vue `__file`, Svelte `__svelte_meta`, `codepress-data-fp`), component owner chains, CSS selectors, trimmed `outerHTML`, and computed layout styles.
  - **Pluggable Send to Fix transports**: HTTP POST, origin/source/channel-pinned iframe `postMessage` (`DK_ANNOTATE_*`), custom `onSubmit` callbacks, and Copy Packet fallback with inline non-blocking status toasts.
  - **Embeddable runtime & formatters**: export `mountAnnotator`, `getAnnotatorRuntimeScript`, `sanitizeRedlinePacket`, `formatRedlineMarkdown`, and `formatRedlineXml` with TypeScript definitions.

## 0.16.0

### Minor Changes

- 0683832: Add declarative timed state transitions (`data-kit-after="<ms>:<state>"` and `data-kit-after="<ms>:<group>:<state>"`) to the built-in behaviour layer so composed mockups can model click → loading → next state and reset flows with zero custom JavaScript.

## 0.15.1

### Patch Changes

- 87759c8: `kit compose` no longer fails with `RangeError: Maximum call stack size exceeded` on a kit whose CSS has an escaped quote in a selector (Tailwind's `[stroke=\'#ccc\']`) megabytes before the next quote. The CSS sanitizer is now one linear scan that reads strings, comments and escapes as the browser does, so the escaped quote no longer opens a string, and a `url()` after an apostrophe in a comment or after a string cut off by a newline is checked too. `@import` is still removed, a `url()` outside the allowlist still becomes `none`, and a string naming a remote URL still becomes `""`.

## 0.15.0

### Minor Changes

- 148dfe0: `@codepress/blog`: posts can carry an optional `hero` (an https or site-relative image URL) and `heroAlt` in their metadata, published in `_schema.json`; a post's share image is now `ogImage`, else `hero`, else the site default. `readingTime(html)` counts the sanitized body at 230 words a minute (rounded up, at least 1), and the HTTP content source returns it on each post and, from the backend's `reading_minutes`, on list summaries. `@codepress/blog/react` adds three opt-in pieces: `PostHero` (the post's hero as an eager, high-priority image in a fixed 2:1 box, or a `GeneratedCover`), `GeneratedCover` (an inline SVG drawn from the post's slug, title and tags, animated by `blog.css` and still under `prefers-reduced-motion`), and `ReadingProgress` (a 3 px bar pinned under the site header). Sites that do not render them, including `createAppBlog` and `createPagesBlog`, render exactly the markup they did before.

  `@codepress/design-kit`: a page in `pages.pages` may set its own `shellReady`, or `false` for a page drawn outside the app's frame, such as a public blog page.

## 0.14.0

### Minor Changes

- d721926: New `kit.mjs figure --page <composed.html> [--href] [--caption] [--alt] [--width] [--fit] [--height] --out <file>` turns a composed page into a plan-page figure in one step, with no screenshot and no browser. The fragment holds the page's own markup and CSS in a declarative shadow root (no iframe), so neither page's CSS reaches the other: `<html>`/`<body>` become `<cp-page-html class="cp-page-root">`/`<cp-page-body>` carrying their classes and `data-*` (the theme), `:root`/`html`/`body` selectors follow them at the same specificity, `@font-face` is hoisted outside the shadow root, `@property` initial values are applied inside it, viewport units and width/height `@media` queries resolve against the design box, and rules a static, inert figure can never use (hover/focus/active states, classes the markup lacks) are dropped. The page is laid out at `--width` (default: the frame width `compose` recorded, else 1280) by `--height` (default `width × 0.625`) and scaled to `--fit` pixels wide (default 640). Scripts, `<meta>`, `<link>`, frames and remote URLs are removed, with one stderr warning when scripts were dropped. `--page` and `--img` are mutually exclusive; `--img` is unchanged. `pageFigureHtml`, `pageSelector`, `mediaMatches`, `viewportToPixels` and `figureSelectorCanMatch` are exported from `@codepress/design-kit/kit`.

## 0.13.1

### Patch Changes

- 7cf6b99: `design-kit fetch --url` and the `codepress` store's requests now go through `HTTPS_PROXY`/`HTTP_PROXY` (lowercase names first) and honour `NO_PROXY`, so they work in a network sandbox that only lets traffic out through a proxy. https goes through a `CONNECT` tunnel with Basic proxy auth when the proxy URL has credentials. A proxy that refuses the tunnel fails with `kit_storage_unavailable: could not reach <host> through the proxy (<status>)`, never printing the proxy's credentials or the URL's query. With no proxy variables nothing changes.

## 0.13.0

### Minor Changes

- e019828: `design-kit fetch --url <download_url> --sha <commit>` installs a kit from a download URL with no key or config, into the same `$TMPDIR/design-kit-<sha>` cache (reused without downloading), checking the manifest's sha and renaming into place atomically. `fetch` now prints the kit's summary line after `path=`, `sha=` and `branch=`. New `kit.mjs figure --img <file> [--href] [--caption] [--alt] [--width] --out <file>` writes a self-contained `<figure>` with the image as a data URI; `kitSummaryLine` is exported from `@codepress/design-kit/kit`.

## 0.12.0

### Minor Changes

- a386bed: `kit find`, `show` and `info` print far less for the same information. `find` prints one line per frame with its widths grouped (`route:orchestrator@{1280,390}  131/136 KB  Orchestrator project`), drops the kind and width columns and any title that only restates the id; the tail still counts every row not shown. `show` collapses runs of identical siblings to one `×N` line and leaves generated ids out of the outline. `info` prints one line (`sha7 built <iso> · stories N · routes N · failed N`, with the failed ids when five or fewer); `info --json` prints the manifest as before. The find formatter is exported as `findMatchLines`.

## 0.11.0

### Minor Changes

- d118c2b: `kit compose` inlines only the CSS a page can use: style rules whose every selector needs a class or id the page lacks are dropped (inside `@media`, `@supports`, `@layer`, `@container` and `@scope` too), and a rule repeated in the same context is written once. A composed screen drops from megabytes to a few hundred KB with identical pixels. `--css full` (option `css: "full"`) keeps every rule.

## 0.10.0

### Minor Changes

- 8c590f6: Composed mockups can be clickable. `kit.mjs compose` keeps the inline `<script>` elements in your `--slot` fragment files (only `type` and `id` stay on the tag), while everything from the kit's captured markup is sanitized as before; a fragment's `<script src>` and every `on…=` handler are still removed. A page that uses `data-kit-toggle="<id>"` (show or hide an element; outside click and Esc close it), `data-kit-tabs` with `data-kit-tab`/`data-kit-panel`, or `data-kit-state="<group>:<name>"` with `data-kit-set` triggers gets a small dependency-free behaviour script inlined once, which needs no network and runs in a `sandbox="allow-scripts"` frame. Behaviour attributes and `hidden` on a `<kit-snippet>` carry onto the elements it expands to, so two captured story states become one switchable group. `--show-new` also outlines behaviour triggers. The sanitizer now checks the first of two same-named attributes, the one the browser uses. It also ends a comment where the browser does (`--!>`, `<!-->` and `<!--->`), and drops a `<style>`, `<title>` or `<textarea>` whose content holds markup, which SVG and MathML would parse as elements; before, captured markup could run script through either. A page with no behaviour attributes and no author scripts composes byte for byte as before.

## 0.9.0

### Minor Changes

- 674255c: Choose where your design kit is stored. A new `storage` key in `design-kit.config.json` picks `github` (the default, unchanged: a GitHub Actions artifact), `codepress` (CodePress keeps the newest kit of each branch, and the workflow signs in with its GitHub OIDC token, so you add no secret), or your own bucket: `s3` for AWS S3, or `r2` for Cloudflare R2, which needs only your account id and bucket name. New commands work the same with every store: `design-kit upload --dir <kit>`, `design-kit fetch` (downloads the newest kit once per commit and prints `path=`, `sha=` and `branch=`) and `design-kit latest` (prints `sha=` and `created=`). `ci-check` finds the newest kit through the same lookup. `init --storage <type>` writes the matching config key and workflow, and `init --workflow-only --force --storage <type>` switches a repository that is already set up. The skill that `init` installs now fetches kits with `design-kit fetch`. Configs without `storage` generate exactly the same workflow as before. If you add `storage` by hand, also bump the pinned package version, because older versions reject the key.

## 0.8.0

### Minor Changes

- 65340b5: `compose` records what a page used, in the page only: each expanded `<kit-snippet>`'s top-level elements carry `data-kit-snippet="<id>"`, and a `<meta name="design-kit-usage">` in the head holds the kit sha, the frame, the snippet ids and the number of `data-kit-new` elements. Nothing else changes, and `kit.mjs` still makes no network call.

## 0.7.0

### Minor Changes

- 464a85c: `kit find` searches the words on screen: every kit write builds `text.json` (each row's visible text, first 600 characters, slot text first), and a row found only by its text prints an excerpt. Kits without `text.json` find as before.

## 0.6.0

### Minor Changes

- 5999430: Stories can list their own capture widths with `parameters.designKit.widths`, so a phone-only story is captured at phone width and left out at desktop width instead of failing there. A `// design-kit: no-story <reason>` comment marks a component file with nothing to show: its gap row has reason `exempt` and the reason as `detail`, instead of `no story`. Both are additive; `kit_version` stays 1. A story that holds the page's main thread, before or after it renders, is now a `timeout` gap instead of stalling the capture (a story that holds it only at a width it does not list is still captured at its own widths), and a second capture in the same process no longer reuses pages from the first one's closed browser.

## 0.5.0

### Minor Changes

- 2691fe7: Design kit: page sources. A `pages.source` name lets two configs capture pages into one kit without erasing each other: a capture rewrites only its own source's frames, rows and gap rows, writes its stylesheet to `css/routes--<source>.css`, and fails with exit 2 naming both sources when a page name is already captured by another. Page hooks can return `beforeReady`, which runs once the shell shows and before the page's ready selector. Terminal's own windows (workspace, Settings, an Orchestrator project) are now captured into CodePress's kit with `pnpm design-kit:pages`; nothing in Terminal's app changes.

## 0.4.2

### Patch Changes

- 9a7fc21: `capture stories` holds each stylesheet's rules once instead of once per kept capture, so a full single-process capture of a large Storybook no longer runs out of heap. The kit output is unchanged.

## 0.4.1

### Patch Changes

- 7d2037e: The package's repository, homepage and issue links now point at `codepressdev/design-kit`, where the source is mirrored with one commit per upstream change and a tag and GitHub Release for every version. `design-kit init` now ends with one line about CodePress after it writes its files. It makes no network call, and the line is not printed on `--dry-run` or when the repository is already set up.

## 0.4.0

### Minor Changes

- 2c07aa2: The workflow `design-kit init` writes now rebuilds the kit only when your UI changed, and keeps kits three times longer.
  - **Rebuilds only when the UI changed.** `design-kit.config.json` has a new, optional `watch` list: the folders and files, relative to the repository root, whose change rebuilds the kit. `init` fills it in with your Storybook and app folders, the workspace packages they depend on (where shared UI usually lives in a monorepo), global styles and tokens, the config, the lockfile and the workflow. A pages-only repository gets the app folder and its workspace dependencies. The daily run compares the git ids of those paths at the newest kit's commit and now, and stops after a few seconds when none changed, without installing dependencies, Chromium or Storybook. The run's summary says why it built or skipped.
  - **Kits last 90 days and never expire unreplaced.** Kits are kept 90 days, the most a public repository allows (a private one may raise `retention-days` to 400). The kit is rebuilt at least every 75 days (`DESIGN_KIT_MAX_AGE_DAYS`), and after each upload the older kits on the branch are deleted. A failed delete is a warning, never a failed run.
  - **New commands** behind the workflow: `design-kit ci-check` prints `build=true|false` and the reason, and `design-kit ci-cleanup --keep <artifact id>` deletes older kits.
  - **Update an existing setup** with `npx @codepress/design-kit@latest init --workflow-only --force`. It rewrites only the workflow and prints the `watch` list to add to your config. Workflows you already have keep running unchanged until you do.
  - The installed `design-kit` skill now reads `watch` from the config when it counts the UI commits since a kit, so its caption matches what triggers a rebuild.

## 0.3.0

### Minor Changes

- ebfe0f8: New command: `design-kit storybook-guide`. It prints an agent skill for adding Storybook to a repository that has none, or extending the one it has, with stories for the components it already has, as one pull request. Tell Claude Code, Codex or Cursor to run `npx --yes @codepress/design-kit storybook-guide` and follow it. The agent surveys your components and tokens. It installs Storybook 9 (8 for older apps), pinned so your React, Next.js and TypeScript versions stay as they are. It fixes the usual first-build failures: peer-dependency conflicts, modules that throw on a missing `NEXT_PUBLIC_*` variable, `next/font`, `next/image` and SVG imports, and `public/` assets. It then writes one stories file per component, covering every variant plus the empty, loading, error and long-text states, and adds a tokens story. It typechecks, builds Storybook, checks that `capture stories` captures the result, and lists anything it skipped with the reason.

  `capture stories` is now checked against Storybook 9 static builds as well as 7 and 8, so `init` no longer warns about Storybook 9. `init`'s "No Storybook" note and the `setup-guide` skill now point at `storybook-guide`.

  The README has a new section, "Keeping the kit in sync". Nothing needs re-running after setup: the workflow `init` wrote rebuilds the kit every day and on demand, and captures whatever stories and pages exist at that commit. Agents always fetch the newest kit. Re-run `init` only to start over, and update the pinned version in the workflow to pick up a new release. The `design-kit` skill that `init` installs, and `storybook-guide`, now ask agents to add or update a component's story in the same pull request as the component, so the next kit captures it.

## 0.2.2

### Patch Changes

- 8ba8871: The README has a new section, "Set it up with your agent": a prompt to paste into Claude Code, Codex or Cursor, what the agent does, how to ask for Storybook when the repository has none, and how to ask for a mockup once the kit exists. The `setup-guide` example no longer pins version 0.1.3.

## 0.2.1

### Patch Changes

- 03dea05: A page's `path` may carry a query string, such as `/apps/my-app?tab=settings`. `capture pages` now compares only the pathname when it checks for a redirect, so the query no longer turns the page into a gap. A page that does redirect to another pathname is still recorded as a gap.
