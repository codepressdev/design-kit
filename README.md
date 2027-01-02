# @codepress/design-kit

> **This repository is a mirror.** `@codepress/design-kit` is developed in
> CodePress's monorepo and synced here, one commit per upstream change. Issues and pull
> requests are welcome: a maintainer lands an accepted pull request upstream,
> and the next sync brings it here. See [CONTRIBUTING.md](./CONTRIBUTING.md).

Two tools in one package, with no runtime dependencies:

- **Capture your UI as a kit.** `design-kit` renders every Storybook story and
  the pages of your running app to static HTML, with the CSS and fonts they
  loaded. The kit is a folder of snippets and a small tool that composes
  self-contained mockups from them, so a mockup uses your app's own frame and
  components and you draw only what is new.
- **Put any agent's artifacts on a canvas.** `design-kit canvas` lays out a
  folder of HTML pages, React (JSX/TSX) artifacts, Mermaid diagrams, Markdown,
  images and URLs on one canvas you can pan and zoom, on your machine. It
  redraws a page as its file changes. Claude Code, Codex, Cursor and other
  agents can put pages on it through its MCP server.

<img src="https://raw.githubusercontent.com/codepressdev/design-kit/main/docs/media/canvas-hero.webp" width="900" alt="The design-kit canvas holding six pages of a demo trip-planning app: a desktop and a phone mockup in HTML, a React chart, a Mermaid flow diagram, Markdown review notes and an SVG brand sheet">

_The canvas on a demo folder: HTML mockups at desktop and phone width, a React chart, a Mermaid diagram, Markdown and an SVG._

It runs on Node 20 or later, on macOS, Linux and Windows. Source, issues and
releases: [codepressdev/design-kit](https://github.com/codepressdev/design-kit).

## Quick start

### The canvas

```bash
npx @codepress/design-kit canvas ./artifacts       # http://127.0.0.1:4747
npx @codepress/design-kit canvas build ./artifacts --out canvas.html
```

The first command serves every page in the folder (default `.`) at
<http://127.0.0.1:4747>, or the next free port, which it prints.
The second writes the whole canvas as one HTML file that opens offline.

[<img src="https://raw.githubusercontent.com/codepressdev/design-kit/main/docs/media/canvas-demo.webp" width="900" alt="A screen recording of the canvas: zooming into the desktop mockup, panning across the pages, picking the phone page from the Pages menu, then the phone page redrawing with a new itinerary item when its file is saved">](https://github.com/codepressdev/design-kit/blob/main/docs/media/canvas-demo.mp4)

_Pan and zoom, focus a page, and a page redraws in place when its file changes ([MP4](https://github.com/codepressdev/design-kit/blob/main/docs/media/canvas-demo.mp4))._

| File                                    | Shown as                                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `.html`, `.htm`                         | the page, in a sandboxed frame                                                                    |
| `.jsx`, `.tsx`                          | a React artifact: its default export, with React, `lucide-react`, `recharts` and Tailwind classes |
| `.mmd`                                  | a Mermaid diagram                                                                                 |
| `.md`                                   | rendered Markdown                                                                                 |
| `.svg`, `.png`, `.jpg`, `.webp`, `.gif` | the image                                                                                         |
| `.url` files, URLs on the command line  | the site, framed when it allows it, otherwise a link card                                         |

Let your agent put its mockups there. With Claude Code:

```bash
claude mcp add design-kit-canvas -- npx -y @codepress/design-kit canvas mcp ./artifacts
```

The agent gets `canvas_add_page`, `canvas_update_page`, `canvas_list_pages`,
`canvas_remove_page`, `canvas_show` and `canvas_share`. Its first call opens
the canvas, and each answer gives the address. Codex and Cursor setups are in
[Agents on the canvas](#agents-on-the-canvas-design-kit-canvas-mcp), and the
canvas itself in [A canvas of a folder](#a-canvas-of-a-folder-design-kit-canvas).

**Share with your team** in the canvas's bar makes it a team-only link on
[CodePress](https://codepress.dev) that your teammates can open
([Share with your team](#share-with-your-team)).

### The kit

```bash
npm install --save-dev @codepress/design-kit @playwright/test
npx playwright install chromium
npx design-kit capture stories      # every story → ./design-kit (or "out")
npx design-kit capture pages        # the configured pages of the running app
node design-kit/kit.mjs find button # the kit's own tool, no install needed
```

<img src="https://raw.githubusercontent.com/codepressdev/design-kit/main/docs/media/kit-compose.webp" width="900" alt="Left: a demo app's App Shell story as the kit captured it from Storybook. Right: the mockup kit.mjs compose made from it, with the captured stat tiles and itinerary card and a hand-drawn Packing list card outlined in a dashed line">

_A story captured from Storybook, and the mockup `kit.mjs compose` makes from it: real components, with the new part dashed._

Playwright is a peer dependency, so the capture drives the Playwright and
Chromium your project already has. The `kit` commands and the canvas need
neither.

Want every screen on one canvas, shareable with your team, and agents that
build it? → [codepress.dev](https://codepress.dev)

## Set it up with your agent

The quickest way in is to let your coding agent do the whole setup. Paste this
into Claude Code, Codex, Cursor or any agent that can run commands in your
repository:

```text
Set up a design kit in this repository. Run
`npx --yes @codepress/design-kit setup-guide` and follow what it prints.
Open one pull request and don't merge it.
```

`setup-guide` prints the setup skill that ships in this package, so the agent
needs nothing installed beforehand. Following it, the agent:

1. Runs `init`, which detects your stack and writes the config, the daily
   workflow and the agent skill (see [Set up in your repository](#set-up-in-your-repository)).
2. Fills in the pages to capture: the command that starts your app, and three
   to eight main screens, each with a selector that shows when it has loaded.
3. Decides between Storybook stories and real pages. With Storybook, it
   captures every story. Without it, it asks you whether to add Storybook,
   capture your real pages, or both. When nobody answers, it captures pages and
   writes stories for the components several screens share.
4. Wires sign-in, when your pages need one, through a seeded test user and the
   repository secrets `DESIGN_KIT_USERNAME` and `DESIGN_KIT_PASSWORD`. It never
   writes a credential; the pull request says which secrets to add.
5. Builds the kit once, checks what it captured, and opens the pull request
   with the counts, any gaps and a screenshot of one composed screen.

No Storybook yet and you want one? Ask for it on its own, before or after the
kit:

```text
Set up Storybook in this repository, with stories for our components. Run
`npx --yes @codepress/design-kit storybook-guide` and follow what it prints.
Open one pull request and don't merge it.
```

`storybook-guide` prints a second skill. The agent installs Storybook 9 (8 for
older apps) without changing your React, Next.js or TypeScript versions,
writes a stories file next to each component covering every variant and the
empty, loading, error and long-text states, adds a tokens story, and lists
anything it skipped, with the reason. React with Vite or Next.js is supported
first; on another stack the agent says plainly what it did not try.

Once the pull request merges, the daily workflow uploads the kit, and the
`design-kit` skill it installed tells your agents to use it. Ask for a mockup
the way you would ask a designer:

```text
Mock up a Billing tab on our settings page, using the design kit.
```

The agent fetches the newest kit, composes the screen from your real frame and
components, and draws only what is new.

## Keeping the kit in sync

Nothing needs re-running after setup.

- **It rebuilds itself, only when the UI changed.** The workflow `init`
  wrote (`.github/workflows/design-kit.yml`) checks every day, and on demand
  from "Run workflow" in the Actions tab or with
  `gh workflow run design-kit.yml`. It builds only when a path in the
  config's `watch` list changed since the newest kit's commit, and at least
  every 75 days (`DESIGN_KIT_MAX_AGE_DAYS` in the workflow) so the kit never
  expires. Any other day it stops after a few seconds, and the run's summary
  says why it built or skipped. "Run workflow" with `force` builds anyway.
- **Kits are kept 90 days, and older ones deleted.** 90 days is the most a
  public repository allows; a private one may raise `retention-days` in the
  workflow to 400 (raise `DESIGN_KIT_MAX_AGE_DAYS` with it). After each
  upload the workflow deletes the branch's older kits, so only the newest is
  stored. A failed delete is a warning, never a failed run.
- **It captures what exists at that commit.** Every build captures the
  stories and pages that exist at the commit it runs on. It never writes
  stories, so a new component shows up in the kit once it has a story. With
  `gaps.componentGlob` set, every component without one is listed in the
  kit's `gaps.json`. The `design-kit` skill and `storybook-guide` ask agents
  to add or update a component's story in the same pull request as the
  component.
- **Agents always use the newest kit.** The installed `design-kit` skill
  fetches the newest kit each time. When UI commits have landed since that
  kit was built, the mockup's caption says so.
- **Re-run `init` only to start over** (`--force`). To pick up a new release
  of this package, update the pinned version in the workflow
  (`DESIGN_KIT_PACKAGE`); the "Run workflow" form's `package` input tries
  another version for one run (and always builds).

### What makes it rebuild: `watch`

`watch` in `design-kit.config.json` lists the folders and files, relative to
the repository root, whose change rebuilds the kit. `init` writes:

- the Storybook folder and the app's folder (when either is the repository
  root, its UI folders such as `src`, `app` and `.storybook` and files such
  as `package.json` and `tailwind.config.ts`, since watching the whole root
  would rebuild on every commit);
- the workspace packages they depend on, directly or through each other,
  since shared UI usually lives there in a monorepo;
- global styles and tokens at the root (`styles`, `tokens`, `theme`, a
  Tailwind or PostCSS config);
- `design-kit.config.json` itself, the lockfile and the workflow.

A pages-only repository (no Storybook) gets the app's folder and its
workspace dependencies. Edit the list freely: add a folder the UI reads from
(fixtures, a shared assets package), or drop one that changes often without
changing what renders. Paths only, no globs. Without `watch`, any commit
rebuilds. The installed `design-kit` skill reads the same list when it counts
the UI commits since a kit, so its caption matches what triggers a rebuild.

### Updating a setup made by an older version

An older workflow keeps working as it is. To switch to the one above, run:

```bash
npx @codepress/design-kit@latest init --workflow-only --force
```

It rewrites only `.github/workflows/design-kit.yml`, at the new pinned
version, and leaves the config, the skill and `AGENTS.md` alone. When the
config has no `watch` list, it prints the one `init` would write; paste it
into `design-kit.config.json`, or the kit rebuilds after any commit. If you
edited the old workflow, copy the new `check` and `cleanup` jobs, the `id:
upload` and `retention-days: 90` on the upload step, the build job's
`artifact-id` output and `DESIGN_KIT_MAX_AGE_DAYS` into it instead. To
refresh the skill as well, run `init --force`, which rewrites the config too.

## Set up in your repository

`design-kit init` sets a kit up as one reviewable change. Run it in the
repository's root, or in a monorepo with `--root <package>` (the config goes
there; the workflow, skill and instructions line go at the repository root):

```bash
npx @codepress/design-kit init --dry-run   # what it found and would write
npx @codepress/design-kit init
```

It looks for Storybook (a `storybook` or `@storybook/*` dependency, or a
`.storybook` folder, in the project or its workspace packages) and its
version, the framework (Next.js, Vite, Remix, Create React App, Astro or
other), the package manager and lockfile, the dev or start script and the
app's local URL, an existing Playwright, and whether the app switches to dark
with a class or a `data-theme` attribute. Then it writes:

- `design-kit.config.json`: the `watch` list, the `stories` section when
  Storybook is found, a `pages` section with `TODO` selectors to fill in, and
  the `theme`.
- `.github/workflows/design-kit.yml`: a daily check (and `workflow_dispatch`)
  on `ubuntu-latest`. A `check` job runs `design-kit ci-check`, which skips
  when no `watch` path changed since the newest `design-kit` artifact's
  commit and that kit is under 75 days old; otherwise the build installs
  dependencies, this package at a pinned version and Chromium, builds
  Storybook and captures the stories, captures the pages once no `TODO` is
  left in the config, and uploads the `design-kit` artifact for 90 days. A
  `cleanup` job, the only one allowed to delete artifacts, then runs
  `design-kit ci-cleanup` to delete the branch's older kits. A run with nothing to
  capture yet (no stories, pages still `TODO`) ends with a warning and
  uploads nothing. The page capture gets
  `DESIGN_KIT_USERNAME` and `DESIGN_KIT_PASSWORD` from repository secrets for
  a sign-in module (`pages.auth.setup`).
- `.claude/skills/design-kit/SKILL.md`: how agents fetch the newest kit,
  compose mockups from it and caption them, and `.agents/skills/design-kit` as
  a symlink to it (a copy when the repository keeps real folders there).
- One line in `AGENTS.md`, or `CLAUDE.md` when only that exists (a new
  `AGENTS.md` when neither does), pointing at the skill.

The home page in the config has a `group` and a `$comment` with a starter
`states` object to copy in. `init --pages` (or `init --workflow-only --force
--pages` later) adds a job that publishes the
[kit canvas](#the-whole-app-on-one-canvas-design-kit-canvas---kit) to GitHub
Pages after each build: the build job runs
`design-kit canvas build --kit design-kit --out "$RUNNER_TEMP/kit-canvas"` and
`actions/upload-pages-artifact`, and a `pages` job, the only one with
`pages: write` and `id-token: write`, runs `actions/deploy-pages` in the
`github-pages` environment. Turn Pages on once (Settings > Pages > Source:
GitHub Actions).

It prints what it found and what is still to decide: the page selectors, the
start command, sign-in, a missing Storybook. It never overwrites an existing
file without `--force` (a repository with a `design-kit.config.json` exits 1,
"already set up") and never writes a secret.

## Where the kit is stored

The config's `storage` key says where the workflow puts each kit and where
`design-kit fetch` and `ci-check` read it. Agents and CI use the same commands
whichever you pick. Choose one at setup with
`init --storage github|codepress|s3|r2`, or later with
`init --workflow-only --force --storage <type>`, which sets the key and
rewrites the workflow in the same run.

| `storage`                                          | Where                         | Upload                                | Reading                               |
| -------------------------------------------------- | ----------------------------- | ------------------------------------- | ------------------------------------- |
| absent, or `{"type": "github"}`                    | a GitHub Actions artifact     | the workflow's `upload-artifact` step | `gh`, signed in to the repository     |
| `{"type": "codepress"}`                            | CodePress                     | `design-kit upload`, no secret        | a CodePress API key                   |
| `{"type": "s3", "bucket", "region"?, "prefix"?}`   | your own AWS S3 bucket        | `design-kit upload`, two secrets      | the `aws` CLI with read access        |
| `{"type": "r2", "accountId", "bucket", "prefix"?}` | your own Cloudflare R2 bucket | `design-kit upload`, two secrets      | the `aws` CLI with an R2 token's keys |

**GitHub** (the default). Nothing to set up. Each kit is a `design-kit`
artifact, kept 90 days on a public repository (the workflow rebuilds before
then) and read through the `gh` CLI.

**CodePress.** CodePress keeps the newest kit of each branch for as long as
the repository is connected. Connect the repository in
[CodePress](https://codepress.dev), then add
`"storage": {"type": "codepress"}`. No secret is needed: the build job has
`permissions: id-token: write`, and `design-kit upload` signs in with the
workflow's GitHub OIDC token, which proves which repository and branch it
comes from. To read a kit, set `CODEPRESS_API_KEY` to an API key of an
organization that connected the repository, or pass `--token-file <path>`
(a file holding the key alone, or a `CODEPRESS_API_KEY=` line). The daily
check reads the newest kit with the key when the repository has a
`CODEPRESS_API_KEY` secret, and otherwise with its own OIDC token (its job
gets `id-token: write` too); when the read fails, it builds. `url` (default
`https://codepress.dev`) and `apiUrl` (default
`https://api.codepress.dev/v1`) point at another CodePress. This needs
CodePress's kit storage, which is on codepress.dev; a repository that is not
connected is refused with `repo_not_connected`.

**Your own S3 bucket.** Create the bucket and an IAM user that may read and
write it, add `"storage": {"type": "s3", "bucket": "my-kits", "region":
"us-east-1"}`, and add the user's keys as the `AWS_ACCESS_KEY_ID` and
`AWS_SECRET_ACCESS_KEY` repository secrets (Settings > Secrets and variables

> Actions). `endpoint` points at another S3-compatible store.

**Your own Cloudflare R2 bucket.** Create the bucket, then an R2 API token
with **Object Read & Write** on it (R2 > Manage API tokens). Add
`"storage": {"type": "r2", "accountId": "<your account id>", "bucket":
"my-kits"}`; the endpoint (`https://<accountId>.r2.cloudflarestorage.com`) and
region (`auto`) follow from the account id. Add the token's keys as the
`R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` repository secrets; the
workflow passes them to the `aws` CLI as `AWS_ACCESS_KEY_ID` and
`AWS_SECRET_ACCESS_KEY`.

In a bucket, each kit is `<prefix>/<branch>/<sha>.zip`, and
`<prefix>/<branch>/latest.json` names the newest; an upload writes the zip
first and `latest.json` last. Older zips stay until you delete them, for
example with a lifecycle rule on the prefix. `s3` and `r2` need the `aws` CLI,
which GitHub's Ubuntu runners have; elsewhere a missing `aws` is an error
that says so.

**The kit canvas in the bucket.** With `"canvas": true` in an `s3` or `r2`
`storage` (or `design-kit upload --canvas`), each upload also publishes the
[kit canvas](#the-whole-app-on-one-canvas-design-kit-canvas---kit) as a static
site at `<prefix>/<branch>/canvas/` (an `aws s3 sync --delete`, after the
kit). Serve that folder (an R2 custom domain, or S3 static website hosting)
to share it. To link straight to one page there, add `--complete-pages`
([why](#the-whole-app-on-one-canvas-design-kit-canvas---kit)). Other storage
types refuse `--canvas`; use `init --pages`.

**GitHub Enterprise Server.** `codepress` storage works only for
repositories on github.com: CodePress connects github.com repositories and
accepts only github.com's OIDC tokens. On GitHub Enterprise Server, use
`github`, `s3` or `r2`, and pass `--repo <owner/name>` where the commands
cannot read it from `GITHUB_REPOSITORY`.

**Adding `storage` by hand?** Bump the pinned version too:
`DESIGN_KIT_PACKAGE` in the workflow and the version in the config's
`$schema`. Versions before `storage` existed reject the key as unknown, so an
older pin fails the run. `init --storage` does both for you.

## Configuration

The commands read `design-kit.config.json` from the working directory or the
nearest folder above it; `--config <file>` names another. Paths are relative
to the config's folder. The shipped JSON schema
([`schema/design-kit.config.schema.json`](./schema/design-kit.config.schema.json),
also `@codepress/design-kit/schema.json`) documents every field, and
`design-kit validate` checks a config against it. A config error, such as an
unknown key or a page without `slots.main`, names the field and exits 2.

```json
{
  "$schema": "./node_modules/@codepress/design-kit/schema/design-kit.config.schema.json",
  "version": 1,
  "out": "design-kit",
  "theme": { "attribute": "data-theme", "dark": "dark", "light": "light" },
  "stories": {
    "root": ".",
    "buildCommand": "npx storybook build --quiet -o storybook-static",
    "staticDir": "storybook-static",
    "widths": [{ "titles": "^(Pages|Layout)/", "width": 390, "height": 844 }],
    "gaps": { "componentGlob": "src/components/**/[A-Z]*.tsx" }
  },
  "pages": {
    "startCommand": "npm run preview -- --port 4173",
    "waitUrl": "http://localhost:4173/",
    "auth": { "storageState": "e2e/.auth/user.json" },
    "shellReady": "#app-header",
    "forbidStrings": ["the test account's API token"],
    "pages": [
      {
        "name": "dashboard",
        "title": "Dashboard",
        "path": "/dashboard",
        "ready": "[data-testid=dashboard-chart]",
        "sourceFile": "src/routes/dashboard.tsx",
        "slots": { "main": ["main"], "list": ["aside nav"] }
      }
    ]
  }
}
```

### `theme`

How the app switches to dark: a class (`"attribute": "class"`, the default,
`dark` on `<html>` and `<body>`) or an attribute such as `data-theme` on
`<html>`. Leave `light` out when light is simply the dark value's absence. The
captures record the theme in the kit's manifest, so `kit compose --theme dark`
needs no config. Pages captured in each theme (`pages.themes`) are never
re-themed by this switch.

### `stories`

Captures every story of a Storybook 7, 8 or 9 static build (any renderer). The
build comes from `--storybook-dir`, `storybookDir`, or `buildCommand`, which
writes `staticDir`; without `staticDir`, `{out}` in the command names a
temporary folder that is removed afterwards.

- `viewport`: each story's first capture (default 1280×800), unless the
  story names a viewport: `globals.viewport.value` (the story's globals, then
  the project's `initialGlobals`) wins, else
  `parameters.viewport.defaultViewport`. A custom name resolves through
  `parameters.viewport.options` (Storybook 9+) or `.viewports` (7 and 8); an
  unknown name is captured at the default with a warning.
- `widths`: more captures for stories whose title matches the `titles`
  regular expression. A story that only works at some widths (a phone-only
  drawer whose `play` opens what the desktop layout never shows) lists its
  own with `parameters: { designKit: { widths: [390] } }` (numbers or
  `{width, height}`): it is captured at exactly those, and a width it leaves
  out is neither a row nor a gap. A failure at a width it lists is still a
  gap, and an empty or malformed list is ignored.
- `fonts`:
  `{dir, faces: [{family, file, weight?, style?, variable?, fallback?}]}`
  gives every story these faces (`file` is a name glob in `dir`;
  `variable` sets a CSS variable on `:root` for apps that read their font from
  one). Without it, the @font-face files the build itself serves are copied
  into the kit.
- `fixedTime`: the instant `Date` returns (default `2026-01-01T12:00:00.000Z`).
- `gaps`: lists the component files no story covers in `gaps.json`.
  `componentGlob` is relative to `root`; stories, tests and specs never count.
  A file with nothing to show (a context provider, a controller, a hook
  wrapper) says so with a comment, `// design-kit: no-story <reason>` (a block
  or JSX comment works too): its row has reason `exempt` and the reason as
  `detail`, so a report can list it apart. A marker with no reason exempts
  nothing; the row stays `no story`.

### `pages`

Captures real pages of the running app at `baseUrl`, or starts it with
`startCommand` (stopped afterwards) once `waitUrl` answers. Each page gets a
fresh browser context, signed in from `auth.storageState` (a Playwright
storage state file) or from the state the `auth.setup` module's default
export returns (`async ({ browser, baseUrl, config }) => state`).

- `pages[]`: `{name, title?, path, ready, sourceFile?, slots, layoutSlots?, widths?, group?, states?}`. `widths` names which of `pages.widths` a page is captured at, for a view the app draws at some sizes only; it defaults to all of them.
  `group` names the part of the app the page belongs to ("Core Workspace",
  "Settings"); the [kit canvas](#the-whole-app-on-one-canvas-design-kit-canvas---kit)
  shows each group's screens together.
  `states` captures the page's other states as well, each its own row:
  `{"loading": {"query": {"demo": "loading"}}, "empty": {"path": "/?demo=empty"}, "error": {"hook": "error"}}`.
  A state's name is lower case letters, digits and dashes (not `default`,
  which is the page itself); it takes `path` (instead of the page's), `query`
  (merged into the path), `ready`, `title` and `hook`. Its row is
  `route:<name>:<state>@<width>`, with `basePage` and `state`, in
  `html/route--<name>.<state>@<width>.html`, and `hooks.page` gets
  `{ ...info, state }` (the state's `name` and `hook`), so a hook can stub the
  API for it. A state that fails is a gap row with its `state`; the page's
  other captures go on.
  `ready` is a Playwright selector that shows once the page has its content.
  `slots` names the regions a mockup replaces: the first selector that matches
  a visible, non-empty element gets `data-kit-slot="<name>"`, and `main` is
  required. A page without a `main` slot is a gap, not a frame.
- `source`: names this config's pages when more than one config captures
  pages into one kit, such as a web app and a desktop app's windows. A capture
  with a `source` rewrites only its own pages' frames and gap rows and leaves
  every other source's in place; its stylesheet is `css/routes--<source>.css`.
  Without one (the default), a capture replaces every page in the kit. Page
  names must be unique across sources: a name another source already captured
  into the kit is a config error that names both sources (exit 2), checked
  before the capture starts and again before it writes. To move a page from
  one source to another, rebuild the kit without the old source's rows.
- `widths`: the sizes every page is captured at (default 1280×800 and 390×844).
- `themes`: the colour schemes every page is captured in (default
  `["light"]`). With `["light", "dark"]` each page is captured twice, with
  Playwright's `colorScheme` set and `theme` passed to the hooks, and
  `kit compose --theme` picks the capture instead of toggling the theme class. Use
  it for an app that themes itself in script, such as one that writes its
  palette into `<html style>` (Terminal does).
- `shellReady`: a selector the app's frame shows before any page content. A
  page's own `shellReady` replaces it for that page; `false` skips the wait,
  for a page drawn outside the frame (a public page such as a blog).
- `layout`: `{selector, attribute, default?}` reads the layout the app chose,
  for apps that render a different frame at phone width;
  `layoutSlots[<that value>]` then replaces `slots`.
- `forbidStrings`: values that must never reach the kit, such as a test
  account's token. When any page's output contains one, as written, escaped
  for HTML or JSON, or (for a token) any long segment of it, the capture
  fails (exit 1) and writes no page, so a CI job uploads nothing.
- `fontsPath`, `copyFonts`: the fonts the pages load are copied into the
  kit's `fonts/` folder (`copyFonts: false` keeps them out); `fontsPath` says
  which URL path holds them when not every font file is one.
- `hooks`: a module exporting `context(context, info)` (may return a cleanup)
  and `page(page, info)` (runs before the page opens; may return
  `{beforeReady, readyFailed, beforeSerialize}`), for routing mock data,
  clicking through to a view (`beforeReady` runs once `shellReady` shows,
  before `ready` is awaited) or adding checks.
- `timeoutMs`, `startTimeoutMs`, `fixedTime`.

### React Native and Expo

An Expo app is captured as its web build: `expo export --platform web` turns
the app into a static site that renders through react-native-web, and
`design-kit serve` serves that folder while the pages are captured. `init`
recognises an Expo app (`expo` with `expo-router` or `react-native-web`) and
proposes:

```json
"pages": {
  "startCommand": "npx expo export --platform web && design-kit serve dist --port 8090",
  "waitUrl": "http://127.0.0.1:8090/",
  "widths": [{ "width": 390, "height": 844 }],
  "pages": [{ "name": "home", "path": "/", "ready": "[data-testid=\"home-screen\"]", "slots": { "main": ["[data-testid=\"main\"]"] } }]
}
```

- **Web support first.** The export needs `react-native-web` and `react-dom`
  (`npx expo install react-native-web react-dom`). Without them, `init` names
  what to add and writes no `pages` section; with nothing else to capture
  either, it writes nothing.
- **`design-kit serve <dir> [--port n] [--host h]`** answers `<path>`, then
  `<path>.html` (an Expo Router static route), then `<path>/index.html`, and
  sends a path with no extension that matches none of them to `index.html`
  (a single-page export, `web.output: "single"`). Use `web.output` `"static"`
  or `"single"`. A `"server"` export renders pages on request, so serve it with
  `npx expo serve` instead. `design-kit` is on the command's PATH when the
  capture runs through `npx`, `pnpm exec` or the workflow `init` writes.
- **Selectors are testIDs.** react-native-web renders `testID` as
  `data-testid` and generates its class names, so name `ready` and the slots
  with `[data-testid="…"]`. Pick a `ready` that shows once the screen has its
  content: the capture keeps every rule react-native-web inserts up to then,
  including those of styles a screen creates after first paint.
- **Phone width only.** 390×844 is the default; add widths for a tablet or
  web layout.
- **Not in scope.** The frames are the web rendering at phone width: no
  pixel-exact iOS or Android chrome (status bar, navigation bar, native
  controls) and no simulator or device screenshots. A screen that uses a
  native-only module renders whatever its web fallback draws.
- **No web build.** A React Native app that cannot export for the web (no
  `react-native-web`, and for Expo no `expo-router` either) is captured
  component by component instead: see
  [React Native without a web build](#react-native-without-a-web-build).

### `ios`

`design-kit capture ios` captures the screens of a native iOS app (SwiftUI,
UIKit, Objective-C, React Native, Flutter: anything that builds an iOS
Simulator `.app`) as `route:` frames. It needs macOS with Xcode; it is not
available on Linux or Windows, where it exits 2 before doing anything.

```json
"ios": {
  "appPath": "build/Build/Products/Debug-iphonesimulator/Wallet.app",
  "buildCommand": "xcodebuild -scheme Wallet -sdk iphonesimulator -derivedDataPath build",
  "bundleId": "com.example.wallet",
  "devices": [{ "name": "iPhone 16 Pro", "width": 393, "height": 852 }],
  "screens": [
    { "name": "home", "group": "Core Flows", "url": "wallet://home",
      "states": { "empty": { "url": "wallet://home?state=empty" } } },
    { "name": "onboarding", "launchArgs": ["-onboarding", "YES"] }
  ]
}
```

- **One warm simulator per device.** Each entry in `devices` uses one
  simulator (its `udid`, else one of that name that is already booted, else
  the first available). It is booted headless (no Simulator.app window) only
  when it is not already running, the app is installed once (`appPath`, after
  `buildCommand` when one is set; without `appPath` the app must already be
  installed) and launched once. A simulator the capture booted is shut down
  at the end, also after Ctrl-C (exit 130, nothing written); one that was
  already running is left running. Either way it gets its appearance back.
- **Screens switch in place.** For each screen and state the capture sends
  `{"route": harnessRoute}` to the app's preview harness (`harnessUrl`, an
  http(s) POST or a WebSocket message) when both are set, else opens its deep
  link (`url`, with `xcrun simctl openurl`), else relaunches the app with its
  `launchArgs`. It waits `settleMs` (default 350) before each screenshot.
- **Light and dark, live.** `themes` (default `["light", "dark"]`) are
  switched with `xcrun simctl ui appearance` on the running app, and each is
  a capture of its own, so `kit compose --theme dark` and the kit canvas's
  dark documents use the dark screenshot.
- **Static Twins.** Each frame is the Retina screenshot in a
  `data-kit-slot="main"` box of the device's size in points, with a
  transparent, positioned element per accessibility element
  (`data-cp-ios-node`, `data-cp-ios-role`, `data-cp-ios-id`,
  `data-cp-ios-label`, `aria-label`, and the label as text), so `kit find`
  and the canvas reach a native screen's words. The accessibility elements
  come from [`idb`](https://fbidb.io) (`brew install idb-companion`,
  `pip install fb-idb`); without it the screenshots are captured alone, with
  a warning.
- **Beside your web pages.** The screens are the page source `source`
  (default `"ios"`): a capture rewrites only its own rows, stylesheet
  (`css/routes--ios.css`) and gap rows, so they sit beside a `pages` source
  such as `web` in one kit. Screen names are unique across sources. Run
  captures into one kit folder one after another, as for `capture pages`:
  two writing at once can drop each other's rows. On the
  kit canvas, each iOS screen carries `ios` in `canvas-index.json`
  (`bundle_id`, `device`, `url`, `states_urls`).
- **Narrower runs.** `--only home,cards` recaptures those screens and keeps
  the rest, `--device "iPad Pro"` one device profile, and `--no-dark` light
  only. A screen whose deep link or screenshot fails is a `gaps.json` row,
  and the rest are still captured.
- **Your own simulator host.** `captureIos(config, { driver })` takes any
  object with the simulator calls `simctlDriver()` makes (see `index.d.ts`).

### `components`

`design-kit capture components [--interactive]` finds the React components
under `include` (default `src/components`, `components`, `apps/*/src/components`
and `packages/ui/src`) and the CSF 3 stories beside them (`*.stories.tsx`, no
Storybook needed), and writes one `component:<name>` row per component to
`components.json`. With `interactive: true` it also builds a small preview app
(`preview/`) with the project's Vite, or esbuild, renders every component in
Chromium at the first of `widths` (default 1280×800) and keeps the rendered HTML
and CSS of each one that mounts cleanly. A component that throws, or needs a
provider it does not get, stays static-only with `interactive_reason`.

```json
"components": {
  "include": ["src/components/**/*.{tsx,jsx}"],
  "interactive": true,
  "widths": [{ "width": 390, "height": 844 }]
}
```

#### React Native without a web build

A project that depends on `react-native` (a plain React Native CLI app, or
an Expo app with neither `react-native-web` nor `expo-router`) has no web
app to capture pages from. `init` recognises it (Framework: React Native
(no web)) and writes a `components` section at 390×844 and no `pages` block.
Its components are captured through react-native-web, with no setup.

In a repository with several Apps (one preview per App), this is decided per
App: an App under `apps/<slug>` whose own `package.json` lists `react-native`
(or, when it lists no dependencies, the repository root's) is built this way,
and a web App beside it builds exactly as it would without one.

- `react-native` resolves to react-native-web, and `.web.tsx`, `.web.ts`,
  `.web.jsx` and `.web.js` files win over the plain ones. `__DEV__` is
  `false`, `process.env.NODE_ENV` is `"production"` and `global` is
  `globalThis`.
- When the project has no react-native-web (or no react-dom at its react
  version), `capture components` installs react-native-web 0.21.3 (and
  `react-dom@<react version>`) with npm into the kit's cache folder:
  `DESIGN_KIT_CACHE_DIR`, else `~/Library/Caches/codepress-design-kit`
  (macOS), `%LOCALAPPDATA%\codepress-design-kit` (Windows) or
  `$XDG_CACHE_HOME/codepress-design-kit` (Linux, `~/.cache` by default).
- The project's own Vite or esbuild builds the preview. A React Native app
  usually has neither (Metro is its bundler), so the kit installs esbuild
  0.27.4, the version of its own esbuild, into the same cache folder; npm
  fetches the esbuild binary for the machine it runs on.
- If an install fails (offline, registry down), every row is static-only
  with `interactive_reason: "React Native preview unavailable: …"` naming what
  to add to the project's devDependencies, and the rest of the kit is still
  written.
- Packages under `node_modules` that ship JSX or Flow (`react-native-*`,
  `@react-native/*`, `@react-native-community/*`, and any other whose file
  fails to parse) are transpiled: JSX by the bundler, Flow by a narrow strip
  of its type-only syntax first. A package with a web build (such as
  react-native-svg) is bundled from its browser or ESM build, not its
  CommonJS one, and a Node built-in it imports (`buffer`) is stood in when no
  browser copy of it is installed.
- A dependency that still does not build (Flow type casts, `*` types) leaves
  out the components that import it: each stays static-only with
  `interactive_reason: "bundle error in <package>: …"`, and the others are
  captured. When the failure cannot be traced to a component, every
  component of that App is static-only with the reason.
- **Stand-ins.** A package with native code (an `ios/` or `android/` folder,
  `expo-module.config.json`, or `codegenConfig` in its `package.json`) and no
  web entry (no `browser` field or condition, no `*.web.*` file, no
  react-native-web dependency) is never bundled. Each of its exports resolves
  to a stand-in, chosen by the export's name: a component (`MapView`) renders
  a placeholder the size its `style` asks for (else a 64px-high strip), with
  a dashed border, its name, the package and a short summary of its props; a
  function (`getToken`) does nothing and returns an inert value (any property
  or call gives itself back, it prints as `""`, and as a promise it never
  settles); a constant (`PROVIDER_GOOGLE`) is that inert value. Deep imports
  of `react-native/…` internals, and names react-native-web lacks, are stood
  in the same way.

**Replicas.** Before the placeholder, the build looks for a replica of the
export, first in the project, then in this package:

1. `.design-kit/replicas/<package>/<Export>.web.tsx` in the project root;
2. `src/replicas/<package>/<Export>.web.tsx` in `@codepress/design-kit`.

`.web.ts`, `.web.jsx` and `.web.js` work too. A scoped package keeps its scope
folder (`@scope/name/<Export>.web.tsx`) and a default export is
`default.web.tsx`. The replica file's default export (or its export named
`<Export>`) is used in place of the real one, with the same props. A replica
also wins over a package's own web build: the package is bundled as usual
and only the exports with a replica are replaced, so a project that uses none
of them builds exactly as before.

This package ships replicas of the common native components, drawn with
their iOS look in light and dark (and an Android look where it differs):

| Package                                                                                         | Replica of                                                     |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `react-native-screens`, `@react-navigation/native-stack` (through `@react-navigation/elements`) | the header: standard and large title, back button, bar buttons |
| `expo-blur`, `@react-native-community/blur`                                                     | `BlurView` (CSS `backdrop-filter`; tint and intensity)         |
| `@react-native-segmented-control/segmented-control`                                             | the segmented control                                          |
| `@react-native-community/slider`                                                                | the slider                                                     |
| `@react-native-picker/picker`                                                                   | the wheel picker (Android: the dropdown field)                 |
| `@react-native-community/datetimepicker`                                                        | inline calendar, compact and wheel pickers                     |
| `react-native-maps`                                                                             | `MapView` and `Marker`: a map drawn offline (approximated)     |
| `expo-video`, `react-native-video`                                                              | the frame or poster with the native controls                   |
| `react-native` (opt-in)                                                                         | `Switch` and `ActivityIndicator` with the iOS look             |

`components.reactNativeReplicas: ["Switch", "ActivityIndicator"]` turns the
last row on (react-native-web draws its own look otherwise), and
`components.replicaPlatform: "android"` draws the Android looks. Each one is
checked against an iOS simulator screenshot (see
[Checking a replica](#checking-a-replica)) except the map, which no offline
drawing can match to a real place's streets, and the Android looks, which
have no emulator screenshots: those are `unchecked`.

**Checking a replica.** `design-kit replica check <package>/<Export>
--reference <png>` renders the replica in headless Chromium at the
reference's size and compares the two in the page: the score is the percent
of pixels that differ (by more than a small colour tolerance, and with no
matching pixel next to them, so anti-aliasing does not count). It writes
`.design-kit/replicas/<package>/<Export>.check.json` and a side-by-side PNG
(reference, replica, differences in red), and exits 1 over the threshold
(default 12%). Options: `--props <json>` (or `@file`; `{"$date": iso}` is a
Date and `{"$el": "Picker.Item", "props": {…}}` an element),
`--width`/`--height` (points; default the reference's pixel size over
`--scale`, 3), `--theme light|dark`, `--platform ios|android`,
`--threshold`, `--backdrop <png>` (drawn under a `BlurView`) and
`--reference-source ios-simulator|android-emulator|published`. A replica
counts as checked only while every check for its platform against a
simulator or emulator passes and its source is the one checked (editing it
unchecks it); a published screenshot never checks it.

**`native_stand_ins`.** Each component row lists what it rendered or called
from native packages, so a caption can say which parts are not the real
thing (rows with none have no key):

```json
"native_stand_ins": [
  { "package": "expo-blur", "export": "BlurView", "kind": "replica",
    "source": "kit", "platform": "ios",
    "check": { "score": 1.2, "threshold": 12, "reference_source": "ios-simulator", "themes": ["dark", "light"] } },
  { "package": "react-native-maps", "export": "default", "kind": "replica",
    "source": "kit", "platform": "ios", "check": "unchecked" },
  { "package": "react-native-maps", "export": "getCurrentPosition", "kind": "placeholder" }
]
```

`kind` is `"replica"` when a replica file rendered, else `"placeholder"`. A
replica row also says where it came from (`source`: `kit` or `project`), the
look it drew (`platform`) and its `check`: the largest score of its passing
checks for that platform, or `"unchecked"`. `kit.mjs show component:<name>`
prints them as `stood in: BlurView (expo-blur, replica, 1.2% from iOS
simulator), …`.

**A story per screen.** Components are captured one by one, so a whole screen
is captured by giving it a story: `src/screens/ProfileScreen.stories.tsx`
whose default export names the screen component (`{ component: ProfileScreen }`)
and whose named exports are its states (`export const Loaded = { args: … }`).
A screen that reads navigation or data hooks needs a story that renders it
inside the providers it expects (a `render` or `decorators`).

Not covered: full-screen capture with navigation, simulator screenshots of
whole screens, and motion (scroll-linked blur, springs).

## Commands

```bash
design-kit init            [--root dir] [--dry-run] [--force] [--workflow-only]
                           [--storage github|codepress|s3|r2] [--pages]
design-kit upload          --dir kit [--config f] [--branch b] [--sha commit]
                           [--canvas] [--complete-pages]
design-kit canvas --kit    [kit-dir] [--poll seconds] [--branch b] [--config f] [--port n]
                           [--live-tiles n] [--no-simulators]
design-kit canvas build --kit [kit-dir] --out dir [--no-components] [--complete-pages]
design-kit canvas --live   local-url [paths…] [--config f] [--port n]
design-kit fetch           [--branch b] [--out dir] [--config f] [--repo owner/name]
                           [--token-file f]
design-kit fetch           --url download-url --sha commit [--branch b] [--out dir]
design-kit latest          [--branch b] [--config f] [--repo owner/name] [--token-file f]
design-kit capture stories [--config f] [--out dir] [--storybook-dir dir]
                           [--only id,... | --only-file f] [--base previous-kit]
design-kit capture pages   [--config f] [--out dir] [--base-url url] [--only name,...]
                           [--ready name=selector] [--screenshots dir] [--timeout ms]
design-kit capture ios     [--config f] [--out dir] [--only name,...] [--device name]
                           [--no-dark]
design-kit serve           dir [--port n] [--host h]
design-kit replica check  package/Export --reference png [--props json] [--width pt --height pt]
                          [--theme light|dark] [--platform ios|android] [--threshold percent]
design-kit replica list   [--kit dir]
design-kit annotate [url]  [--agent claude|codex|agy|<cmd>] [--agent-arg arg]
                           [--port n] [--root dir] [--endpoint url] [--no-open]
design-kit kit info|find|show|compose ...   [--kit dir]
design-kit validate        [--config f]
design-kit ci-check        [--config f] [--since sha --kit-created iso | --no-kit]
                           [--force] [--package spec] [--max-age-days n]
design-kit ci-cleanup      --keep artifact-id
design-kit setup-guide
design-kit storybook-guide
```

`upload`, `fetch` and `latest` work with the configured storage (see
[Where the kit is stored](#where-the-kit-is-stored)). `upload` sends a built
kit (`codepress`, `s3` and `r2`; with `github` it exits 2, since the
workflow's upload step does it). `fetch` downloads the newest kit once, into
a folder in `$TMPDIR` unless `--out` says otherwise, and
prints `path=`, `sha=`, `branch=` and the kit's summary line (as `kit info`
prints it); a second `fetch` of the same kit downloads nothing.
The folder is `design-kit-<sha>`; with `codepress` storage a key of the stored
kit follows, since two organizations can each store a kit of one commit. Read
`path=` rather than building the name.
`fetch --url <download_url> --sha <commit>` needs no key and no config: it
installs from a download URL already looked up (with `codepress` storage, the
`download_url` of the latest route, read through the CodePress Platform MCP)
into the same cache folder, which it reuses when complete, also when the URL is
signed again. It streams the zip to
a scratch folder beside the target, unzips it there, checks that
`manifest.json` names `--sha`, and renames it into place, so a refused or
expired URL (`forbidden`), a broken zip (`bad_archive`) or another commit's kit
(`sha_mismatch`) exits 1 with one line and leaves nothing behind, as does an
`--out` folder that holds files but no kit (`out_not_empty`, left untouched). Of two
fetches racing for one kit, the loser keeps the winner's folder. The URL's
query string is never printed. `latest` prints the newest kit's `sha=` and `created=`.
Without `--branch` they read the default branch. A store's refusal keeps its
name (`forbidden`, `no_kit`, `repo_not_connected`, …), a store that cannot be
reached is `kit_storage_unavailable`, and both exit 1.

`ci-check` and `ci-cleanup` are the workflow's steps. `ci-check` gets the
newest kit on the branch from the storage's `latest` (for `github`, the
newest unexpired `design-kit` artifact through `gh`; from
`GITHUB_REPOSITORY` and `GITHUB_REF_NAME`, or `--repo` and `--branch`), or
takes it from `--since` and `--kit-created`. It fetches that commit (shallow,
no file contents) and compares the git tree or blob id of each `watch` path
there and at `HEAD`; a missing path is a value of its own, so a deleted path
counts as changed. It prints `build=true` or `build=false` and the reason
(`changed: src`, `watched files unchanged since 3f2a9c1`, `refresh before
expiry: …`, `no kit yet on this branch`, `forced …`, `an explicit package was
given …`) and writes them to `$GITHUB_OUTPUT` and the step summary. A kit
that cannot be looked up or fetched builds. `ci-cleanup` (`github` storage
only) deletes the branch's kits older than `--keep` and warns about any it could not delete;
both always exit 0 unless the config is invalid.

`setup-guide` prints the agent skill for setting a kit up in a repository
that has none, as one reviewable pull request: run `init`, decide between
Storybook stories and page capture, wire sign-in through repository secrets,
build the kit once and report what it captured. An agent without the skill
installed can run `npx --yes @codepress/design-kit setup-guide` and
follow what it prints.

`storybook-guide` prints the agent skill for a repository with no Storybook,
or one with components that have no stories, as one reviewable pull request.
The agent surveys the components and tokens, installs Storybook 9 (8 for
older apps) pinned to the repository's React, Next.js and TypeScript, and fixes
the usual first-build failures: peer-dependency conflicts, modules that throw
on a missing environment variable, `next/font`, `next/image` and SVG imports,
and `public/` assets. It writes one stories file per component, covering
every variant and the empty, loading, error and long-text states, adds a
tokens story, and lists anything it skipped, with the reason. It typechecks,
builds Storybook and checks that `capture stories` captures it. An existing
Storybook is extended, never re-initialised. React with Vite or Next.js is
supported first. Run `npx --yes @codepress/design-kit storybook-guide`.

`--only` re-captures just those stories (Storybook ids, with or without the
`story:` prefix and width) and copies every other row from `--base`, byte for
byte. The two captures share one kit folder and keep each other's files: run
both with the same `--out`.

Exit codes: 0 done, 1 a capture could not run (no Storybook build, the app
did not start, a forbidden string) or `init` found the repository already set
up, 2 a config or usage error. A story or page that fails is a
`gaps.json` row and does not fail the run. That includes a story that holds
the page's main thread: every wait on its page has a timer outside the page,
so it becomes a `timeout` gap instead of stalling the run. A story that timed
out is captured once more after the main pass, in a new browser with fewer
pages at once, twice the time budget and the same settle rules, since a heavy
story that missed its budget beside many others usually renders in time on a
quieter machine. Its other widths are not captured again, and a story that
threw is not retried. A row that fails again is a gap with its latest reason
and `attempts: 2`. When `DESIGN_KIT_RETRY_UNTIL` is set, the retry starts a
story only if its timed-out rows can end by then, and stops waiting when it
comes: a story it did not start or had not finished keeps its first-pass gaps
without `attempts`, and the log says how many and why.

Operational knobs: `DESIGN_KIT_CONCURRENCY` (browser pages at once, default
4), `DESIGN_KIT_RETRY_CONCURRENCY` (browser pages at once in the retry of
timed-out stories, default half the cores, at least 1),
`DESIGN_KIT_RETRY_TIMEOUT_MS` (budget per capture in that retry, default
twice the story budget), `DESIGN_KIT_RETRY_UNTIL` (Unix seconds by which that
retry must be done; unset, it has no deadline),
`DESIGN_KIT_STORY_TIMEOUT_MS` (render and, separately, settle budget per
story, default 15000), `DESIGN_KIT_QUIET_MS` (how long the DOM must stay
unchanged, default 600), `DESIGN_KIT_PARAMS_READ_MS` (how long a failed capture
waits to read the story's `designKit.widths`, default 1000), `DESIGN_KIT_PLAN`
(`0` turns off reading every story's declared viewport and widths before the
captures, so each story is first captured at the default viewport as before),
`DESIGN_KIT_SHEET_CACHE` (`0` sends every stylesheet's rules from the page
at every capture, instead of only the sheets whose rules differ from every
sheet sent before in the run), `DESIGN_KIT_TIMINGS_FILE` (per-phase capture times),
`DESIGN_KIT_STOP_TIMEOUT_MS` (how long stopping the app may take).

## Capture rules

- Time is frozen at `fixedTime`, the time zone is UTC, the locale en-US,
  `Math.random` and `crypto` random values are seeded, and animations,
  transitions and the caret are off.
- A story is captured after Storybook's `storyRendered` event (its `play`
  function has finished), fonts, frame and image loads, no request in flight,
  and six frames plus `DESIGN_KIT_QUIET_MS` with no DOM change. A story that
  throws, never renders or never stops changing is a gap. A story driven by a
  live timer or a looping script can tell it is being captured from
  `window.__DESIGN_KIT_CAPTURE__ === true`, set before any page script runs,
  and render one still state of it instead.
- Attributes are serialized in sorted order, and React `useId` values are
  renumbered in pages, so the markup depends on the final state, not on timing.
- Story captures only reach the local Storybook server: every other host and
  port is refused, and the browser caches the server's files (not its HTML)
  for the run. Same-origin images
  become data URIs, canvases become images, iframes lose their documents, and
  form state is written into attributes.

## The kit (`kit_version: 1`)

```
design-kit/
  manifest.json   {kit_version, sha, built_at, counts, sources, theme?, css?}
  index.json      story rows, sorted by id
  routes.json     page rows
  text.json       {id: the row's visible text, first 600 characters}
  html/story--<id>@<w>.html, html/route--<name>@<w>.html
  html/route--<name>@<w>.dark.html  the dark capture of a page source with themes
  css/stories.css every rule the Storybook preview loaded, deduplicated
  css/routes.css  every rule the captured pages loaded, deduplicated
  css/routes--<source>.css  the same, for the pages of one page source
  fonts/          the fonts both use
  gaps.json       [{id|component|route, reason, detail?, source?}]
  kit.mjs         the tool, copied into every kit so tool and data match
```

A row is `{id, kind: "story"|"route", title, component?, file, width, height,
bytes, slots?, source_file?, source?, css?, body_class?, html_attrs?,
body_attrs?}`; a page row from a page source carries `source` and its
stylesheet in `css`. Ids are
`story:<storybook-id>@<width>` and `route:<name>@<width>`; file names use `--`
instead of `:`, so the kit uploads as a CI artifact as it is. Always find a
row's markup through its `file`. `manifest.css` may name another stylesheet
per source (`{stories, routes}`). With page sources, `manifest.sources.routes`
keeps the kit's totals and adds `page_sources.<source>` with each one's own,
and `themes` when that source captured more than one.

A page of a source that captures each theme carries `theme` (the theme of
the row's own capture, light unless light failed), `theme_switch: "capture"`
and `variants: {dark: {file, bytes, slots, body_class, html_attrs,
body_attrs}}`. The id stays `route:<name>@<width>`; `compose --theme dark` uses
the dark variant, and a page without one is composed as captured with a
warning on stderr (exit 0), never with a theme class its app does not use. A
page of such a source that failed has one gaps.json row whose `themes` lists
the themes it failed in.

## `kit.mjs`

The tool needs only Node: no install and no network.

```bash
node kit.mjs info [--json]           # one line: sha, build time, counts (--json: the manifest)
node kit.mjs find button             # ≤ 30 lines: id (widths grouped), size, title
node kit.mjs find "transfer app"     # the words on screen work too
node kit.mjs show <id> [--full]      # path, size and an outline (≤ 2 KB) or the markup
node kit.mjs compose --frame route:dashboard@1280 --slot main=new.html \
  [--theme light|dark] [--show-new] [--css pruned|full] --out page.html
node kit.mjs figure --img shot.png [--href '#cp-page:<key>'] [--caption text] \
  [--alt text] [--width px] --out figure.html
node kit.mjs figure --page page.html [--href '#cp-page:<key>'] [--caption text] \
  [--alt text] [--width px] [--fit px] [--height px] --out figure.html
```

`figure` needs no kit: it writes a self-contained `<figure>` fragment, inside
a link when `--href` is given (a fragment such as `#cp-page:<key>`, which
links a plan page to a screen page, or a relative link), with the caption and
alt text escaped. It warns on stderr when the fragment is over 1 MB.

- `--img` embeds the `.png`, `.jpg` or `.webp` image as a data URI.
- `--page` renders a page `compose` wrote (or any self-contained HTML page)
  in one step, with no screenshot: its markup and CSS go into a declarative
  shadow root (`<template shadowrootmode="open">`, no iframe), so neither
  page's CSS reaches the other. `<html>`/`<body>` become
  `<cp-page-html class="cp-page-root">`/`<cp-page-body>` with their classes and `data-*`
  (the theme), and `:root`, `html` and `body` selectors follow them.
  `@font-face` is hoisted outside the shadow root, where fonts load. The
  page is laid out at `--width` design pixels (default: the frame width
  `compose` recorded, else 1280) by `--height` (default `width × 0.625`), with
  `vh`/`vw` units and width/height `@media` queries resolved against that
  box, and shown scaled to `--fit` pixels wide (default 640), clipped.
  Rules a static, inert figure never uses (hover, focus and active states,
  classes the markup lacks) are left out. Scripts, `<meta>`, `<link>`, frames
  and remote URLs are dropped; dropped scripts are named in one stderr
  warning.

`info` prints one line, such as
`480e11d built 2026-11-15T18:58:59.954Z · stories 12821 · routes 133 · failed 13`,
and names the failed ids from `gaps.json` when there are five or fewer;
`info --json` prints `manifest.json` as it is.

`find` prints one line per frame: rows that differ only by `@<width>` share
it, with the widths in braces and one size per width (or one size when they
print the same), for example
`route:orchestrator@{1280,390}  131/136 KB  Orchestrator project`. A frame
captured at one width prints its plain id. The title is left out when it only
restates the id (`Chat/SubAgentBlock/Orchestrator Row` for
`story:chat-subagentblock--orchestrator-row`), and a route's trailing
` (1280)` is dropped; a frame whose widths have different titles prints each,
separated by `|`. `find` lists the rows holding every word of the query in their id, title,
component, source file or visible text. Rows with the words in the id come
first, then the title, component or source file, then the text only; among
rows that tie, one whose text holds the whole query comes first. A row found
only through its text ends with a quoted excerpt of about 60 characters
around the words, so you see why it matched. When more rows match than the
30 lines hold, rows found by name fill the list but its last 5 lines are kept
for rows found by text, and the closing line counts the rows each left out
(`+37 more by name, +3 more by on-screen text; narrow the query`). The
formatter is exported as `findMatchLines(matches)` from
`@codepress/design-kit/kit`, so the cloud Orchestrator's `design_kit_find`
prints the same lines.

`show` prints the row's header (id, kind and size, title, file, source,
slots) and an outline of at most 2 KB: one line per element down to depth 4,
a run of identical siblings (each with what is nested under it) printed once
with `×N`, and generated ids (`radix-…`, React's `_r…_` and the capture's
renumbered `_k…_`) left out. `show --full` prints the markup. The text
is `text.json`, built
whenever a capture writes the kit: each row's markup without its scripts,
styles, SVG, head and templates, tags and attribute values dropped, entities
decoded and whitespace collapsed, with the row's `data-kit-slot` regions
first (so a page's own words come ahead of the navigation every page
repeats), cut to 600 characters. Rows an incremental build copies from its
base get text too, and a page capture refuses a `text.json` holding a
`forbidStrings` value as it does the markup. A kit without `text.json` finds
by id, title, component and source file only.

`compose` writes one self-contained page: the frame's markup with slots
filled and every `<kit-snippet id="…">` expanded, its CSS inlined, every
relative `url()` that names a file in the kit (fonts included) as a data URI,
and `data-kit-sha`/`data-kit-id` on `<html>`. Each expanded snippet's
top-level elements carry `data-kit-snippet="<id>"`, and a
`<meta name="design-kit-usage">` in the head holds a JSON record of the kit sha,
the frame, the snippet ids and how many `data-kit-new` elements the page has.
The record stays in the page: `kit.mjs` makes no network call. Scripts, event handlers,
`<link>`s and SVG animation are removed, and URLs pass an allowlist: only
relative references, fragments and `data:` survive, read the way the browser
reads them. The one exception is your own code: an inline `<script>` (no
`src`) in a `--slot` fragment file is kept in place, with only its `type` and
`id`. Nothing executable from the kit's captured markup survives, a fragment's
`<script src>` is removed, and `on…=` handlers are removed everywhere, your
fragments included. `--theme dark` applies the manifest's theme, or, for a
page captured in each theme, uses its dark capture. Elements marked
`data-kit-new` get a visible outline with `--show-new`, and behaviour triggers
(below) a blue one. An unknown frame, slot
or snippet id exits 2, naming near matches. `--kit <dir>` (or
`DESIGN_KIT_DIR`) points at a kit other than the tool's own folder.

`compose` inlines only the CSS the page can use. Once the body is final, it
collects every class and id on the page's elements (hidden ones and
`<template>` content included), every word in your inline scripts (so a class
a script adds keeps its rules) and the theme classes. A style rule is dropped
only when every selector in its list needs a class or id the page lacks;
pseudo-classes, pseudo-elements, attribute parts and the arguments of `:is`,
`:where`, `:has` and `:not` never count, and escapes (`hover\:bg-muted`,
`w-\[38px\]`) are read as the browser reads them. Rules inside `@media`,
`@supports`, `@layer`, `@container` and `@scope` are pruned the same way and
an emptied block goes (a named `@layer` stays, since it sets the layer
order). `@font-face`, `@keyframes`, `@property`, other at-rules and rules with
no class or id are kept as written. A rule repeated in the same at-rule
context is written once, its last copy. A composed screen drops from
megabytes to a few hundred KB with identical pixels. A class your script
builds from pieces (`"is-" + state`) is not seen; `--css full` (option
`css: "full"`) keeps every rule, as before 0.11.

### Clickable mockups

A composed page can switch tabs, open and close menus, dialogs and toasts,
swap between a component's captured states, submit and check forms, mirror
what is typed and filter lists, on click or tap. Mark it up with these attributes
in your slot fragment, and `compose` inlines a small behaviour script once, at
the end of the body (no network, no storage; it works in a
`sandbox="allow-scripts"` frame). A page that uses none of them composes
exactly as before.

| Attribute                                               | What it does                                                                                                                                                                                                                                  |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `data-kit-toggle="<id>"` on a trigger                   | Shows or hides the element with that id and sets `aria-expanded`. A click outside it, or Esc, closes what a toggle opened.                                                                                                                    |
| `data-kit-tabs` on a container                          | Its `[data-kit-tab="<name>"]` triggers show the matching `[data-kit-panel="<name>"]` and hide the others, with `aria-selected`. The first tab starts selected unless one has `aria-selected="true"`.                                          |
| `data-kit-state="<group>:<name>"` on each state         | Nothing by itself: the group starts in the state of its first element without `hidden`.                                                                                                                                                       |
| `data-kit-set="<group>:<name>"` on a trigger            | Shows every element of the group in that state and hides the rest of the group.                                                                                                                                                               |
| `data-kit-after="<ms>:<state>"` on a `[data-kit-state]` | Transitions after `<ms>` ms (clamped to 50–10000 ms) when entered via click, keyboard or a chained timer (never on initial page load). Use `"<ms>:<group>:<state>"` to target another group.                                                  |
| `data-kit-set="a:x b:y"` (space-separated pairs)        | Switches several groups in one click (`"modal:closed toast:saved row:visible"`). A single `"<group>:two words"` still reads as one pair.                                                                                                      |
| `data-kit-open="<id>"` / `data-kit-close="<id>"`        | Only shows, or only hides, the element with that id (a dialog, drawer or toast), so a second click never closes it by accident. What `data-kit-open` opened closes on Esc, an outside click, or a click on the element itself (its backdrop). |
| `data-kit-reset` on a trigger                           | Puts every group, form, field, filter, binding, tab and opened element back as the page loaded. `data-kit-reset="toast row"` resets only those groups.                                                                                        |
| `data-kit-submit="<group>:<state> …"` on a `<form>`     | Its submit button, or Enter in a field, never reloads: a valid form switches to those states; an invalid one to `data-kit-invalid` (on its first invalid field, else on the form) and the browser says what is wrong.                         |
| `data-kit-bind="<key>"` on a field                      | As it changes, `[data-kit-text="<key>"]` shows its value (its own text while the value is empty), `[data-kit-when="<key>"]` shows while it has one (a checkbox: checked), `[data-kit-when-empty="<key>"]` while it has none.                  |
| `data-kit-filter="<id>"` on a text field                | Typing hides the `[data-kit-item]` elements in `#<id>` whose text (or the attribute's own value) does not contain it, case ignored, and shows `[data-kit-empty]` there when none is left.                                                     |

To make captured stories interactive, compose each state as its own snippet
and put the attributes on the `<kit-snippet>`: they (and `hidden`) are copied
onto every top-level element the snippet expands to, a story's portal
included.

```html
<kit-snippet
  id="story:primitives-dropdownmenu--closed@1280"
  data-kit-state="menu:closed"
  data-kit-set="menu:open"
></kit-snippet>
<kit-snippet
  id="story:primitives-dropdownmenu--open@1280"
  data-kit-state="menu:open"
  data-kit-set="menu:closed"
  hidden
></kit-snippet>
```

A click anywhere on the closed story shows the open one, and a click on the
open one goes back. Links and buttons inside a trigger only switch the state;
they do not navigate or submit.

For click → loading → done flows (with a reset), put `data-kit-after` on the
transient state. Switching the group again before the timer fires cancels the
pending transition:

```html
<div data-kit-state="save:idle">
  <button type="button" data-kit-set="save:loading">Save changes</button>
</div>
<div data-kit-state="save:loading" data-kit-after="800:done" hidden>
  Saving…
  <button type="button" data-kit-set="save:idle">Cancel</button>
</div>
<div data-kit-state="save:done" hidden>
  Saved.
  <button type="button" data-kit-set="save:idle">Reset</button>
</div>
```

Forms, live text and filters need no script either. A required field
submitted empty goes to `form:error`; filled, to `form:saving` and on to
`form:saved`; the preview follows what is typed, and the list filters as you
type:

```html
<form data-kit-submit="form:saving" data-kit-invalid="form:error">
  <input name="rule" required data-kit-bind="rule" placeholder="Rule name" />
  <button type="submit">Add rule</button>
</form>
<p data-kit-state="form:error" hidden>Name the rule first.</p>
<p data-kit-state="form:saving" data-kit-after="600:saved" hidden>Saving…</p>
<p data-kit-state="form:saved" hidden>
  Added <b data-kit-text="rule">the rule</b>.
</p>

<input type="search" data-kit-filter="rules" placeholder="Filter rules" />
<ul id="rules">
  <li data-kit-item>Production deploy cap</li>
  <li data-kit-item>Staging runner budget</li>
  <li data-kit-empty hidden>No rules match.</li>
</ul>
<button type="button" data-kit-reset>Reset</button>
```

Write the page as it looks before anything is clicked: the behaviour script
changes nothing at load, so what a browser without scripts, `figure --page`
and a plan canvas's Static Twin draw is that first state.

#### State groups on the plan canvas

A page on the plan canvas (`design-kit canvas`, and every host of
`PlanCanvas`) shows its `data-kit-state` groups as a strip of pills at the end
of its label: the shown state pressed, and Reset. A pill switches the page's
live frame and its Static Twin alike; the pills scroll sideways (a mouse wheel
too) and Reset stays at the end, set apart from them. A state just chosen, by
its pill or by the host (a `PlanCanvasPage`'s `kitState`, such as the kit
canvas's Global State), is scrolled into the strip's view. The page's bridge says its groups to
the canvas as `cp-plan-kit-states` (`{ groups: [{ group, states, active }] }`)
at load and after each change, and takes `cp-plan-set-kit-state`
(`{ group, state }`) and `cp-plan-reset-kit-state` (`{ group? }`); inside the
page, `window.__designKitRuntime` has `groups()`, `set(group, state)` and
`reset(groups?)`, and fires `design-kit:states` on each change. A group with
one state has no pills, and a label narrower than 240 screen px (low zoom)
shows its title alone.

A trigger that already has `data-state`
(Radix-style markup) gets `open`/`closed` or `active`/`inactive` there too, so
its own styling follows, and a trigger that is not a button or link gets
`tabindex="0"` so Enter and Space work. Elements the behaviours hide are
hidden even when their own CSS sets a `display`. Native interactivity needs
nothing: `<details>`/`<summary>`, `popover` with `popovertarget`, form
controls and `aria-*` all survive compose. Anything else is a few lines of
your own `<script>` in the fragment.

## Live in-app annotation (`Send to Fix`)

Annotate your running app directly while using it—across routes, modals, and
responsive viewports—and click **Send to Fix** to write a structured redline
packet to `.design-kit/redlines/` and optionally dispatch your local coding
agent (`claude`, `codex`, `agy`, or a custom command) or POST to a team webhook
or CodePress cloud endpoint.

<img src="https://raw.githubusercontent.com/codepressdev/design-kit/main/docs/media/send-to-fix.webp" width="900" alt="The annotator over a demo trip page: a numbered pin on the Book the stay button and a dashed region box around the budget card, each note listed above the toolbar with Send to Fix">

_A pin and a region box, each with its note, ready for **Send to Fix**._

### Zero-code CLI (any framework)

Attach `<design-kit-annotator>` and the `/__design-kit/fix` receiver to any
running local dev server without changing your app's code (macOS, Linux, and
Windows):

```bash
npx @codepress/design-kit annotate http://localhost:3000 --agent claude
# options: --agent claude|codex|agy|<cmd> --agent-arg <arg> --port <n> --root <dir> --endpoint <url> --no-open
```

### Vite dev plugin (`@codepress/design-kit/vite`)

Injects `<design-kit-annotator>` in `serve` (dev) mode only. Production
`vite build` output contains **zero** annotator bytes unless both `enabled: true`
and a remote `endpoint` are explicitly configured.

```ts
// vite.config.ts
import { defineConfig } from "vite";
import { designKitAnnotate } from "@codepress/design-kit/vite";

export default defineConfig({
  plugins: [
    designKitAnnotate({
      agent: "claude", // "claude" | "codex" | "agy" | ["my-agent", "--fix"]
    }),
  ],
});
```

### Next.js & custom servers (`@codepress/design-kit/next`)

Mount a dev-only App Router route handler and a tiny client `<DesignKitAnnotator />`
wrapper (or inject `getNextAnnotatorScript` / `getAnnotatorScriptHtml`). Set a
shared `DESIGN_KIT_ANNOTATE_TOKEN` environment variable (or pass the same
`token` option to both the route handler and the client/script helper) so both
sides agree on `X-Design-Kit-Token`:

```ts
// app/api/design-kit/fix/route.ts
import { createNextFixHandler } from "@codepress/design-kit/next";

export const POST = createNextFixHandler({
  agent: "claude",
  token: process.env.DESIGN_KIT_ANNOTATE_TOKEN,
});
```

```tsx
// components/DesignKitAnnotator.tsx ("use client")
"use client";
import { useEffect } from "react";
import { mountAnnotator } from "@codepress/design-kit/annotate";

export function DesignKitAnnotator({ token }: { token: string }) {
  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    const ctrl = mountAnnotator({
      transport: {
        type: "http",
        url: "/api/design-kit/fix",
        headers: { "X-Design-Kit-Token": token },
      },
    });
    return () => ctrl.destroy();
  }, [token]);
  return null;
}
```

To forward redlines to a team webhook or CodePress cloud endpoint instead of
writing locally, pass `endpoint` (and optional `headers`) to
`designKitAnnotate`, `design-kit annotate --endpoint <url>`, or
`mountAnnotator({ transport: { type: "http", url: endpoint, headers } })`.

### What **Send to Fix** writes & security

- Writes `.design-kit/redlines/<timestamp>/packet.md`, `packet.json`, and
  `step-*.png`, updates `.design-kit/redlines/latest.md`, and ensures
  `/.design-kit/redlines/` is listed once in `.gitignore`.
- Guards `/__design-kit/fix` with a per-server random capability token
  (`X-Design-Kit-Token`), loopback socket + `Origin` verification, an 8 MB body
  cap, and path-traversal rejection (`..` / `\`).
- Spawns local agents asynchronously with `shell: false` and safe argv arrays,
  never shell-interpolating untrusted DOM content. On Windows, npm-installed
  `.cmd` shims cannot be spawned with `shell: false`, so pass an `.exe` path or
  explicit argv array (for example `["node", "path/to/agent-cli.js"]`).

## Programmatic use

```js
import {
  capturePages,
  captureStories,
  loadConfig,
} from "@codepress/design-kit";

const config = loadConfig("design-kit.config.json");
await captureStories(config, { out: "design-kit" });
await capturePages(config, {
  out: "design-kit",
  baseUrl: "http://localhost:4173",
  storageState: await signIn(),
  hooks: { context: (context) => context.route("**/api/**", mockApi) },
});
```

`capturePages` also takes `forbidStrings` and `stripOrigins` (more origins to
remove from markup, such as a mock API's) and a `session` object whose
`interrupted` flag stops it between pages. A harness that starts its own
servers or builds before calling `capturePages` can call
`assertPageSources(config, out)` first: it throws the same `ConfigError`
(`exitCode` 2) for a page another source already captured into `out`, before
anything starts.

## A canvas of a folder (`design-kit canvas`)

```bash
npx @codepress/design-kit canvas ./artifacts
```

`design-kit canvas [paths|urls…]` lays out every page in a folder (default `.`)
on a canvas you can pan and zoom, at <http://127.0.0.1:4747> (or the next free
port, which it prints). Pages are `.html`/`.htm`, `.svg`, `.png`, `.jpg`,
`.webp`, `.gif`, `.md` (rendered), React artifacts (`.jsx`, `.tsx`), Mermaid
diagrams (`.mmd`), `.url` files and URLs given on the command line (link
pages). Other files are listed as skipped in the terminal and in the canvas's
info popover. A page's key is its path relative to the folder.

- **Claude-style React artifacts.** A `.jsx` or `.tsx` file whose default
  export is a component is compiled (sucrase) and mounted in its frame, with
  React, react-dom, `lucide-react`, `recharts` and Tailwind classes bundled in
  the package, so it renders offline. An import of anything else draws an
  "Unsupported import: <name>" card; a syntax error draws a card with its line.
- **Mermaid.** A `.mmd` file is drawn with the Mermaid the package bundles.
- **URL pages.** The CLI asks each site whether it may be framed
  (`X-Frame-Options`, `Content-Security-Policy: frame-ancestors`). A site that
  allows it is framed; one that refuses, or cannot be reached, is a card with
  **Open in browser**. claude.ai refuses, so to see a Claude artifact on the
  canvas save its code as a `.jsx` file, or paste it with **+ Add → Paste
  code**. The canvas checks public URLs once per run (a HEAD, or a GET whose
  body it never reads) and never checks a private address: a host, or a
  redirect's host, that resolves to a loopback, private, link-local or
  carrier-grade NAT address is not asked and shows as a card. So a local dev
  server's URL (`http://localhost:3000`) is a card too; open it in the
  browser, give the canvas the page's files instead, or frame your app's
  configured pages with [`--live`](#live-pages-design-kit-canvas---live-local-url).

- **Live reload.** Editing a file redraws its page in place; deleting it takes
  it off the canvas. A page keeps its place across edits, and across a delete
  and re-create.
- **Saved layout.** Drag a page by its label and its place is saved in
  `canvas.json` beside the pages:
  `{ "version": 1, "title"?, "share"?, "pages": [{ "key", "title"?, "viewport"?: { "width", "height"? }, "placement"?: { "x", "y" } }] }`.
  Set `title` and a page's `title` or `viewport` there by hand. A
  `canvas.json` that is not valid is read as no layout, with a warning, and is
  kept as `canvas.json.bak` when the first move rewrites it; one with a newer
  `version` is never overwritten.
- **+ Add.** Drop files on the canvas (or choose them) to copy them into the
  folder, or paste a URL to add a link page. **Paste code** saves pasted HTML,
  JSX/TSX or Mermaid as a new file in the folder. An agent can write files into
  the folder; they appear as they are saved.
- **Pages menu, zoom, Fit, Open and page links.** `?node=<key>` opens the
  canvas at that page; each page's label copies its link.
- **One file to send.** `design-kit canvas build [paths] --out canvas.html`
  writes the canvas as one self-contained HTML file, every page inlined, that
  opens from `file://` with no server and no network. The React and Mermaid
  runtimes are put in the file once, only when a page uses them. Each JSX
  page is compiled as the file is written, so it runs where a
  Content-Security-Policy forbids eval.

### Share with your team

Press **Share with your team** in the bar (**Share** on a phone) and the
canvas becomes a team link on CodePress, copied for you:

1. Not signed in yet, CodePress opens in a new tab ("Finish in your
   browser…"). Sign in, or sign up: a new account gets a workspace for your
   team. Cancel there, or press Cancel, and nothing is uploaded.
2. Back on the canvas it says "Uploading N pages…", then **Shared ✓** with
   the link (copied), Copy, and an Invite box for a teammate's email.
3. Only people in your CodePress organization can open the link. Sharing
   again (after editing a page, say) updates the same link: it is kept in
   `canvas.json` as `"share": { "canvas_id", "share_url", "org" }`. With
   several organizations, "Shared to <org> · change" lets you pick another.

The same, headless: `design-kit canvas share [paths]` prints the sign-in link
(and opens it unless `--no-open`), waits, then prints the team link;
`--change-org` signs in again to pick another organization. An agent can call
the MCP tool `canvas_share`, which answers the sign-in link to show you, then
the team link; it never sees a token.

Sign-in uses OAuth with PKCE, coming back to the canvas's own port on
127.0.0.1. The tokens are kept in your user config folder
(`~/.config/codepress/design-kit.json`, or `$XDG_CONFIG_HOME`; on Windows
`%APPDATA%\codepress\design-kit.json`), readable by you alone, never in the
project or `canvas.json`. `design-kit canvas logout` forgets them.
`CODEPRESS_API_URL` points sharing at another CodePress (staging, say).
A canvas holds at most 50 pages, 5 MB of HTML a page and 40 MB in all.

Options: `--port <n>` (the first port to try), `--open` (open your browser),
`--title <text>`.

The server listens on 127.0.0.1 only and serves nothing outside the folders
you name. Every page runs in a sandboxed frame (`allow-scripts`, no
same-origin), so a page's script cannot read the canvas's page or storage or
change files. The viewer is prebuilt into the package (`dist/canvas/viewer.js`),
so `npx` needs no build step. The React and Mermaid runtimes are prebuilt too
(`dist/canvas/runtime/`, stored compressed) and load only in the frames of the
pages that need them, from the local server, never from a CDN.

## The whole app on one canvas (`design-kit canvas --kit`)

```bash
npx @codepress/design-kit canvas --kit            # the newest kit, fetched if need be
npx @codepress/design-kit kit canvas ./design-kit # the same (alias)
```

`design-kit canvas --kit [kit-dir]` lays out a design kit: every captured page
as a screen, at each width side by side, in its config `group`, with the
Storybook components on a second tab. Without a folder it uses
`DESIGN_KIT_DIR`, the config's `out`, `./design-kit`, and otherwise fetches the
newest kit from the config's storage (`github`, `codepress`, `s3` or `r2`),
as `design-kit fetch` does.

- **Controls.** App Screens or Components (with their counts), Both widths,
  Desktop or Phone, a filter, Light or Dark (the dark capture when the kit has
  one), the zoom, and **Share with your team** as on a folder's canvas.
- **Global State.** Default, Loading, Empty and Error (every state the kit
  captured) switch every screen that has that state at once; a screen
  without it keeps its own page. Each screen's document holds all of its
  states (`data-kit-state="kitview:<state>"`), so a switch reloads nothing,
  and each card's own state strip still switches it alone. On the Components
  tab a component's stories are its states.
- **Reload.** It watches the kit's `manifest.json` (a capture writes it
  last): when it changes, only the screens whose rows or CSS changed are read
  again, in place, and the view keeps its zoom and pan. `--poll <seconds>`
  (5 or more) also asks the storage for a newer kit and fetches it.
- **Static site.** `design-kit canvas build --kit [kit-dir] --out <folder>`
  writes the same canvas as plain files: `index.html`, `canvas-index.json`,
  `assets/` (the viewer), `.nojekyll`, every screen and component at each
  width and theme in `screens/` and `components/`, and `parts/`, which holds
  the fonts, styles and images they share, once. A kit whose pages repeat
  large fonts takes about a hundredth of the space it would as complete
  pages. Every path is relative, so it works from any host or sub-path
  (GitHub Pages, Cloudflare Pages, Vercel, a bucket); the host only has to
  serve files. `--no-components` leaves the stories out. It replaces only
  `screens/`, `components/`, `assets/` and its own files in `parts/` in that
  folder.
- **Links to one page need `--complete-pages`.** By default a page is stored
  as `screens/<id>@<width>[.dark].html.bin`, which the canvas joins with its
  shared parts, so `screens/<id>@<width>.html` is not a page you can open or
  link to. `design-kit canvas build --kit --complete-pages` (and
  `design-kit upload --canvas --complete-pages`) writes each page as one
  complete HTML file at that address instead, as versions before this one
  did. The canvas opens both kinds of site, and sites built by earlier
  versions.
- **Browsers.** The canvas supports Chrome and Edge 111, Safari 16.4,
  Firefox 115 and newer. Where a browser runs it but has no
  `DecompressionStream` to unpack the pages, each card says it is too old.
- **`canvas-index.json`** (`schema_version: 1`, schema
  `@codepress/design-kit/canvas-index.schema.json`): the kit's commit,
  branch and times, its groups and screens (each with its widths, states,
  rows, documents and a revision per width), its component groups and
  components, and its gaps. When the pages are stored in parts it also has
  `part_files`, the shared files, and `parts` on each screen and component,
  the ones each page needs. `buildCanvasIndex` and `validateCanvasIndex` are
  exported for a hosted indexer. An earlier version's `validateCanvasIndex`
  refuses an index with those two fields.

#### Pages stored in parts, from your own code

`@codepress/design-kit/canvas/parts` opens such pages in a browser (it
imports nothing), with your own way of fetching files:

```js
import {
  createPageReader,
  pagePartNames,
  partPath,
  storedPagePath,
} from "@codepress/design-kit/canvas/parts";

const site = "https://kit.example.com/";
const index = await (await fetch(`${site}canvas-index.json`)).json();
const reader = createPageReader({
  fetchPart: (name) => fetch(site + partPath(name)),
});

const screen = index.screens[0];
const width = screen.widths[0];
const path = screen.files[width].light;
const parts = pagePartNames(index, screen, width, "light");
// null for a site of complete pages: `path` is the page itself.
const html = parts
  ? await reader.open({
      fetchPage: () => fetch(site + storedPagePath(path)),
      parts,
    })
  : await (await fetch(site + path)).text();
```

Keep one reader for the whole canvas: it downloads each shared part once and
keeps them, up to `maxBytes` (128 MB by default). It checks each part against
the SHA-256 in its name, so a host that answers with something else is an error
too. `open` rejects with a `PagePartsError` when anything is missing or damaged,
whose `part` names the shared part that failed, and never gives a page without
it. The reader unpacks files with `DecompressionStream`. Without it, `open`
rejects with the code `unsupported_browser`, unless the host sends the files
with `Content-Encoding: gzip`, so the browser has unpacked them already.

Pages that share a large file are all ready the moment it arrives. To show
them one at a time, so the first is painted before the next is joined, pass
`open` a `beforeJoin` that waits for the page's turn. `createPageTurns` from
`@codepress/design-kit/canvas` gives turns by the rank you set:
`beforeJoin: () => turns.take(path)`.

A download that receives nothing for 20 seconds is given up, and the pages
waiting for it are rejected. `fetchPart` and `fetchPage` are given an
`AbortSignal` for `fetch`, so the request ends too. Opening a page again
tries again. With many pages on one shared file, each would wait in turn: pass
`partSource(name)`, the file's link or a count of the person's retries, and a
file given up is rejected at once until that answer changes.

`@codepress/design-kit/canvas/parts/write` writes the form, in Node, one page
at a time: `createPagePartsWriter({ out })`, then `add(path, html)` for each
page, `finish()` and `close()`; `indexWithParts(index, result)` adds the lists
to the index.

### Live iOS simulators on the kit canvas

A kit with iOS screens (`design-kit capture ios`) shows each one as its
**Static Twin**, the captured picture, and opens a live simulator in a card
only when you ask: **▶ Live** on the card (or a double-click on it).

- **Where the simulators come from.** The local server borrows them from the
  CodePress Terminal running on this machine, which keeps a few warm
  simulators for canvas tiles (macOS with Xcode, or x86sim). It finds
  Terminal through `CODEPRESS_TERMINAL_SIMULATOR_URL` and
  `CODEPRESS_TERMINAL_HOST_SECRET`, or Terminal's own files in
  `~/.codepress-terminal`. Without Terminal, or with simulators turned off in
  it, the cards stay Static Twins and the bar says why.
- **The bar.** `Simulators: 1/4` counts the simulators in use (yours and
  agents') against Terminal's cap; it turns amber when every one is taken.
  Its popover lists each lease and **Stop live** ends yours.
- **A live tile.** While the simulator starts, the Static Twin stays under
  "Acquiring warm iPhone 16 Pro…". Then the card shows its frames: a click is
  a tap, a drag a swipe, the wheel scrolls, typing types, and the tile's bar
  names the device and has Home and Stop (Escape stops too; on a touch screen
  Home is also in the card's "⋯" menu). Light/Dark and the Global State follow
  onto the simulator (each state's deep link from `ios.states_urls`).
- **Stop.** The card becomes a Static Twin again, drawn from the simulator's
  last picture. `--live-tiles <n>` (1 to 8, default 1) is how many cards may
  be live at once: one more moves the oldest simulator to the new card.
  `--no-simulators` turns live tiles off.
- **When an agent holds the simulators** the card keeps its Static Twin and
  names the agent's tab; nothing an agent holds is taken.
- **Security.** Every live route needs the canvas's write token, the
  Terminal secret never leaves the server, and `canvas build --kit` and
  **Share** carry no live controls: a shared or exported kit is Static Twins.

### Live pages (`design-kit canvas --live <local-url>`)

`design-kit canvas --live http://localhost:3000` frames your app's dev server
directly: every page in the config's `pages`, and every state with a `path`
or `query` of its own, at each configured width, laid out like the kit
canvas, so hot reload shows on every screen. A page whose path leaves that
origin (`//other.host/x`) is left out and named. Only that exact origin is
framed this way: a `.url` file, a URL given on the command line or one added
with **+ Add** that names a loopback or private address is still not asked
and stays a card. With no folder given, moves are kept in
`.design-kit/live-canvas.json` beside the config.

## Agents on the canvas (`design-kit canvas mcp`)

`design-kit canvas mcp [folder]` is an MCP server (stdio) that lets a coding
agent put its mockups on your canvas. Configure it once and you never run a
command: the agent's first call opens the canvas on 127.0.0.1 (port 4747, or
the next free one) if none is open on the folder yet, and every answer gives
the address to open, such as `Open http://127.0.0.1:4747/?node=login.html`.
The folder (default `.`) is made if it is missing.

<img src="https://raw.githubusercontent.com/codepressdev/design-kit/main/docs/media/canvas-agent.webp" width="900" alt="Left: a canvas_add_page call sent to design-kit canvas mcp and the server's answer with the canvas address. Right: the canvas at that address, showing the new Invite phone page beside the others">

_A `canvas_add_page` call and its answer, beside the canvas at the address it gave._

| Tool                 | What it does                                                                                                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `canvas_add_page`    | `{ title, html \| jsx \| path \| url, viewport?, placement? }`: writes the page into the folder, named after its title (`Login · v2` → `login-v2.html`), with its title, size and place in `canvas.json` |
| `canvas_update_page` | `{ key, title?, html \| jsx \| path \| url?, viewport?, placement? }`: changes a page's content (of its own kind) or its entry; `null` clears a field                                                    |
| `canvas_list_pages`  | the pages as the canvas shows them: key, title, kind, viewport, placement                                                                                                                                |
| `canvas_remove_page` | `{ key }`: deletes the page's file and its entry                                                                                                                                                         |
| `canvas_show`        | the canvas's address, and the canvas itself inline where the app shows MCP Apps                                                                                                                          |
| `canvas_share`       | `{ path?, title?, change_org? }`: shares the folder's canvas with your team on CodePress (see [Share with your team](#share-with-your-team)): the sign-in link to show you first, then the team link     |

- **One canvas per folder.** Every agent session on the same folder shares
  one viewer: a session uses the one already open on it, whether another
  session or you started it (`design-kit canvas`), rather than opening
  another. The open viewer is recorded in a per-user cache folder
  (`~/.cache/design-kit/canvas-viewers`, or
  `%LOCALAPPDATA%\design-kit\canvas-viewers`), never in your folder. A
  viewer a session opened stays open while that session runs; the next call
  of any other session opens it again. A `design-kit canvas` you start while
  an agent's viewer is open runs beside it and says so: both show the same
  folder, and agents keep using the first.
- **Your moves are kept.** Pages and `canvas.json` are written as a person
  would write them. Every write of `canvas.json` (a drag in the viewer, a
  tool, `kit compose --canvas`) reads it again under a short lock
  (`canvas.json.lock`), so what another process saved meanwhile is kept. A
  lock is taken over only when its process is gone.
- **Names stay in the folder.** File names are made from the title (letters,
  digits and `-`), so a title like `../../x` gives `x.html` in the folder.
  Names Windows keeps for devices (`con`, `prn`, `aux`, `nul`, `com1`–`com9`,
  `lpt1`–`lpt9`, with any extension) are refused with why. A `path` already
  inside the folder is put on the canvas where it is; any other is copied in.
- **JSX.** `jsx` is written as a `.jsx` file and shown as a React page: a
  module whose default export is the component, with React, `lucide-react`,
  `recharts` and Tailwind classes available (see
  [A canvas of a folder](#a-canvas-of-a-folder-design-kit-canvas)).
- **MCP Apps.** In apps that show MCP Apps (`io.modelcontextprotocol/ui`:
  Claude's web and desktop apps, VS Code Copilot, Goose…), `canvas_add_page`
  and `canvas_show` also show the canvas in the conversation: the viewer with
  every page inlined, read-only, as `canvas build` writes it
  (`ui://design-kit/canvas`). JSX pages run there too: they come compiled,
  so the app's default policy, which allows no eval, does not stop them.
  Other apps get the address only.

Composed mockups go there too: `design-kit kit compose --frame <id> … --canvas
./artifacts` writes the page into the folder (as `<frame id>.html`, or as
`--out` names it inside the folder) with the frame's size as its viewport in
`canvas.json`. Composing the same frame again replaces that page.

### Claude Code

```bash
claude mcp add design-kit-canvas -- npx -y @codepress/design-kit canvas mcp ./artifacts
```

### Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.design-kit-canvas]
command = "npx"
args = ["-y", "@codepress/design-kit", "canvas", "mcp", "./artifacts"]
```

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "design-kit-canvas": {
      "command": "npx",
      "args": [
        "-y",
        "@codepress/design-kit",
        "canvas",
        "mcp",
        "${workspaceFolder}/artifacts"
      ]
    }
  }
}
```

A relative folder is resolved against the folder the agent starts the server
in, which is the project for Claude Code and Codex.

### Tell the agent (`AGENTS.md` / `CLAUDE.md`)

```markdown
## Mockups

Write mockups, screens and diagrams as HTML (or JSX) into ./artifacts with the
design-kit-canvas MCP tools (canvas_add_page, canvas_update_page): they appear
on the canvas at once. Give each page the viewport it was drawn for, such as
{ "width": 390, "height": 844 } for a phone, and tell me the address the tool
answers with.
```

The same guidance ships as an agent skill in the package,
`skills/canvas/SKILL.md`; copy it into `.claude/skills/canvas/` (or your
agent's skills folder).

## Canvas (`@codepress/design-kit/canvas`)

The canvas lays HTML pages out side by side on a surface you can pan and zoom,
the way a design tool lays out frames. CodePress draws its plan and share
canvases with it. It comes in three parts:

- `@codepress/design-kit/canvas`: the model and the page bridge, with no
  React. The model (`layoutPages`, `fitView`, `focusView`, `zoomTo`,
  `movePage`, `touchFrames` and the rest) does the canvas's arithmetic. The
  bridge (`injectPlanBridge`, `planBridgeCspSources`, `parsePlanBridgeMessage`)
  is the script a page's frame runs to report its size and pass wheel and
  pinch gestures to the canvas. `isChromium` and the HTML helpers
  (`scanHtmlTags`, `planInsertionPoints`, `cspEdits`) are here too, and the
  generic pan and zoom maths is under the `panZoom` namespace.
- `@codepress/design-kit/canvas/react`: the `PlanCanvas` component,
  `usePlanCanvasView` (a view held by the parent, so the zoom outlives the
  canvas), `useTransformNudge`, `PlanSkeleton`, and the pan and zoom hooks
  (`usePanZoomView`, `usePanZoomInput`, `useNativeScrollPan`,
  `useCoarsePointer`). React 18 or 19 is an optional peer dependency: install it
  only if you use this part.
- `@codepress/design-kit/canvas/canvas.css`: the component's stylesheet. Every
  class starts with `cpc-`, and the colours come from CSS variables you can set
  on `.cpc-canvas` to match your theme: `--cpc-background`,
  `--cpc-foreground`, `--cpc-muted`, `--cpc-muted-foreground`,
  `--cpc-primary`, `--cpc-primary-foreground`, `--cpc-accent`,
  `--cpc-border`, `--cpc-ring`, `--cpc-radius-md`, `--cpc-shadow-sm`,
  `--cpc-shadow-lifted`, `--cpc-linked-glow` and `--cpc-end-inset`.

```tsx
import { injectPlanBridge } from "@codepress/design-kit/canvas";
import { PlanCanvas } from "@codepress/design-kit/canvas/react";
import "@codepress/design-kit/canvas/canvas.css";

<PlanCanvas
  pages={[
    {
      key: "home",
      title: "Home",
      render: (frame) => (
        <iframe
          ref={frame.ref}
          style={{ ...frame.style, ...frame.reveal }}
          onLoad={frame.onLoad}
          srcDoc={injectPlanBridge(html)}
          sandbox="allow-scripts"
        />
      ),
    },
  ]}
/>;
```

The published package ships the canvas built (`dist/canvas`, ES modules with
type declarations); `npm run build:canvas` builds it from `canvas/src`. The
TypeScript source is published too, under
`@codepress/design-kit/canvas/src/*`, for bundlers that compile it
themselves.

## Contributing and license

The source is on GitHub at
[codepressdev/design-kit](https://github.com/codepressdev/design-kit), where issues
and pull requests are welcome; see its `CONTRIBUTING.md`. MIT licensed: see
[`LICENSE`](./LICENSE).
