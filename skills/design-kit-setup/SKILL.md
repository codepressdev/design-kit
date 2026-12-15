---
name: design-kit-setup
description: "Set a design kit up in a repository that has none, as one reviewable pull request: run `npx @codepress/design-kit init`, fill in the pages it captures, decide with the person whether to add Storybook stories or capture real pages, wire sign-in through repository secrets, build the kit once locally, and report what it captured. Use when asked to set up a design kit, add design-kit to a repository, or make mockups use the app's real components."
---

# Set up a design kit

A design kit is the app's real markup for mockups: every Storybook story and
the app's main pages, captured as static HTML with their CSS and fonts by
`@codepress/design-kit`. Agents compose mockups from it, so the frame and the
existing components are real and only the new parts are drawn by hand.

Your job is **one reviewable pull request** that sets a kit up: a config, a
daily GitHub Actions build that uploads the kit, and a `design-kit` skill (plus
one line in `AGENTS.md` or `CLAUDE.md`) so the repository's agents use it. You
never merge it.

## 1. Run `init`

From the repository root (or with `--root <subpackage>` when the app lives in
one package of a monorepo):

```bash
npx --yes @codepress/design-kit init --dry-run   # what it found and would write
npx --yes @codepress/design-kit init
```

It detects Storybook and its version, the framework, the package manager, the
dev script, Playwright and the dark-theme mechanism, then writes:

- `design-kit.config.json`: the `watch` list (the UI folders, the workspace
  packages the app uses, the lockfile and the workflow), the stories (when
  Storybook is found), a `pages` skeleton with `TODO` selectors, and the
  theme;
- `.github/workflows/design-kit.yml`: a daily check (and manual dispatch) that
  builds only when a `watch` path changed since the last kit or that kit is 75
  days old, uploads the `design-kit` artifact for 90 days and deletes the
  older ones. Check the `watch` list covers every folder the UI renders from;
- `.claude/skills/design-kit/SKILL.md` and `.agents/skills/design-kit`: how
  agents fetch the kit, compose mockups and caption them;
- one line in `AGENTS.md` (or `CLAUDE.md`) pointing at that skill.

It never overwrites a file: a repository that already has
`design-kit.config.json` exits 1 with "already set up". Stop there and tell the
person a kit is already configured; replace it with `--force` only when they ask.

Read the summary it prints. Its **Still to decide** list is your checklist for
the rest of this skill.

## 2. Storybook or pages: the judgment calls

**Storybook present.** Keep the `stories` section `init` wrote and capture
every story. Then add pages when the app has a dev server that can be reached
locally (step 3); a kit with pages has frames that new content can go into.

**No Storybook.** Propose one of these to the person, through the Orchestrator
when you work for one, in a short message with your recommendation:

- (a) **add Storybook** with stories for the components, covering their
  default, empty, loading, error and long-content states: follow
  `npx --yes @codepress/design-kit storybook-guide`, which installs a pinned
  Storybook, writes a stories file next to each component, and adds the
  `stories` section to the config `init` wrote;
- (b) **capture real pages** from the dev server (step 3);
- (c) **both**.

When nobody answers, do (b), plus (a) for components that are clearly reusable
(buttons, inputs, cards, dialogs, tables that several screens share). Say in the
pull request which you did and why.

**React Native or Expo:** read [React Native and Expo](#react-native-and-expo)
in step 3 first. Without a web build the app has components and no pages.

**Supported first:** Storybook 7, 8 and 9 static builds of any renderer, page
capture of any URL, and new stories for React only. For another stack (Vue,
Svelte, Angular, an older Storybook), capture pages and say honestly in the
pull request that new stories were not written, and why.

## 3. Fill in the pages

Replace the `TODO`s in `pages`:

- `startCommand` and `waitUrl`: the command that serves the app and a URL that
  answers once it is up. `init` guessed them from the dev script, a Playwright
  `baseURL` or the framework's default port; check them.
- `pages[]`: the app's main screens, usually three to eight (home or
  dashboard, a list, a detail, settings). For each, `name` (lowercase, the
  kit's `route:<name>` id), `path`, `ready` (a selector that shows once the
  page has its real content, not a spinner) and `slots.main` (the selector of
  the main content region that mockups replace, such as `main`). Add other
  slots, such as `list` for a side list, where a screen has them.
- `shellReady`: a selector the app's frame shows before any page content,
  when it has one.
- `forbidStrings`: values that must never reach the kit, such as a test
  account's token or real customer data the pages might render. A page whose
  markup carries one fails the whole capture, and nothing is uploaded.

The workflow skips page capture while any `TODO` is left.

### React Native and Expo

**With a web export.** `init` recognises an Expo app (`expo` with
`expo-router` or `react-native-web`) and proposes its static web export:
`startCommand` runs `expo export --platform web` and `design-kit serve dist`,
`waitUrl` is `http://127.0.0.1:8090/`, and `widths` is 390×844 only.

- When it says the app has no web support, add what it names
  (`npx expo install react-native-web react-dom`), check that
  `npx expo export --platform web` builds, and run `init --force` again. Ask
  the person first when adding web support changes their app.
- react-native-web renders `testID` as `data-testid` and generates its class
  names, so write `ready` and the slots as `[data-testid="…"]`. Add a
  `testID` to each screen's root and its main content region where one is
  missing; that is the one change to the app this needs.
- Make `ready` a testID that shows once the screen has its data, not the
  screen's root: what renders later is missing from the frame.
- With `web.output: "server"` in `app.json`, replace `design-kit serve dist`
  with `npx expo serve`; `"static"` and `"single"` work as proposed.

**Without a web build** (`init` prints Framework: React Native (no web): a
React Native CLI app, or an Expo app with neither `expo-router` nor
`react-native-web`). There are no pages to capture, so skip the rest of this
step and step 4. `init` wrote a `components` section at 390×844 and no
`pages` block, and the capture renders the components through
react-native-web with no setup (installing it, and esbuild when the project
has neither Vite nor esbuild, into the kit's cache folder; the machine needs
npm and the registry once). In a repository with several Apps this is decided
per App: one under `apps/<slug>` whose `package.json` lists `react-native` is
captured this way, and a web App beside it is captured as before.

- Write a CSF story per screen and per shared component that matters
  (`ProfileScreen.stories.tsx`: `export default { component: ProfileScreen }`
  and one export per state, with the providers the screen needs in `render`
  or `decorators`). No Storybook install is needed; the capture reads the
  files.
- After the local build (step 5), read `native_stand_ins` in
  `components.json` (`kit.mjs show <id>` prints them on its `stood in:`
  line). Each row is a native-only part drawn as a labelled `placeholder` or
  a `replica`; a replica row says how close it is (`check`: its score from a
  simulator, or `unchecked`). The kit draws its own replicas, iOS look in
  light and dark, of the native-stack header (`react-native-screens`,
  `@react-navigation/native-stack`), `BlurView` (`expo-blur`,
  `@react-native-community/blur`), the segmented control, slider, picker and
  date picker, `react-native-maps` (approximated: never checked, as no
  offline drawing matches a real place), `expo-video` and
  `react-native-video`. To draw React Native's own Switch and spinner with
  the iOS look, set `components.reactNativeReplicas` to
  `["Switch", "ActivityIndicator"]`; `components.replicaPlatform: "android"`
  draws the Android looks, which are unchecked.
- Replace each placeholder that shows in a frame with a replica, one at a
  time, in at most 5 attempts each:
  1. Write `.design-kit/replicas/<package>/<Export>.web.tsx` (a default
     export is `default.web.tsx`) from the component's source and docs in
     `node_modules`: its default export renders in place of the real one,
     takes the props that change its look and ignores the rest, and draws
     with React Native primitives or DOM elements, with no network. It
     reads the theme with `useColorScheme()` from `react-native`.
  2. Get a reference: a screenshot of the real component, light and dark,
     from an iOS simulator or Android emulator when the person's simulator
     tools can run one: a tiny screen that shows only the component on a
     plain background, at a known size in points, taken at 2x so it stays
     small. Keep the two beside the replica as
     `<Export>.reference-light.png` and `<Export>.reference-dark.png`.
     Without a simulator, use a screenshot from the library's docs with
     `--reference-source published`: the replica stays `unchecked`.
  3. Run the check with the light reference, then with the dark one and
     `--theme dark`. `--width` and `--height` are the whole reference's
     size in points, and `--scale` its pixels per point:
     `npx design-kit replica check <package>/<Export> --reference <png> --props '<json>' --width <pt> --height <pt> --scale 2 --theme light`.
     It writes `.design-kit/replicas/<package>/<Export>.check.json` and a
     side-by-side, `<Export>.check-<theme>.png` (reference, replica,
     differences in red), beside the replica. The score is the percent of
     pixels that differ; it passes at 12% or less.
  4. Look at the side-by-side, fix what differs (size, radius, colour,
     spacing, font weight), and check again, until it passes or the fifth
     attempt.
  5. Build again (step 5) to see the replica in its frames. Commit the
     replica, its references and `check.json`, and ignore the side-by-sides
     (`.design-kit/replicas/**/*.check-*.png`). Editing a replica makes it
     unchecked until it is checked again.
     In the pull request, list each replica with its score, each one that did
     not pass with what is still off, and the placeholders left.

**Either way**, say in the pull request what the frames are not: the web
rendering at phone width, with no pixel-exact iOS or Android chrome (status
bar, navigation bar, native controls) and no simulator or device screenshots.
A screen built on a native-only module shows a replica when the kit or the
project has one, else its web fallback, or a placeholder when the package has
no web version.

## 4. Signing in

When the pages need a signed-in user:

- Use a **seeded test user** or the app's **mock mode** (a mock API, fixture
  data, a demo flag), never a real person's account.
- Sign in with a Playwright `storageState`, produced in CI: write a small
  module named in `pages.auth.setup` whose default export signs in
  (`async ({ browser, baseUrl }) => state`) with credentials it reads from the
  environment. The workflow passes `DESIGN_KIT_USERNAME` and
  `DESIGN_KIT_PASSWORD` from repository secrets to the page capture.
- **Never commit a credential**, a token or a saved storage state. Say in the
  pull request exactly which secrets the person must add (Settings → Secrets
  and variables → Actions) and what they are for.

## 5. Build once locally

Before opening the pull request, build the kit once with the commands in the
new `.claude/skills/design-kit/SKILL.md` ("When there is no kit"), into a
scratch folder outside the repository, and check it:

```bash
node "$KIT/kit.mjs" info                 # counts: stories, pages, failures
cat "$KIT/gaps.json"                     # what failed, and why
node "$KIT/kit.mjs" compose --frame route:<page>@1280 --out "$TMPDIR/frame.html"
```

Check that composed pages are clickable too: compose one with a fragment that
uses the kit's behaviour attributes (the generated skill lists them:
`data-kit-set`, `data-kit-open`, `data-kit-submit`, `data-kit-bind`,
`data-kit-filter`, `data-kit-reset` and more), click through it, and check the
page before any click is the state you wrote. The generated skill already
tells the repository's agents to wire every new screen this way.

Open one composed frame in a browser and take a screenshot. Fix what you can
(a wrong `ready` selector, a page that needs data) and run it again. Never
commit the kit itself.

## 6. Open the pull request

The description says:

- what `init` found (Storybook and version, framework, package manager);
- what the kit captured: the number of stories and pages, and every gap with
  its reason;
- the screenshot of one composed frame;
- the secrets to add, if any, and the choice made in step 2;
- anything unsupported on this stack, said plainly.

After it merges, the workflow's first scheduled or manual run uploads the
kit, and the repository's agents start composing mockups from it.

## 7. Optional: live in-app annotation (`Send to Fix`)

When the person also wants to annotate their running local app and send
multi-step UI fixes directly to their coding agent (or a team webhook /
CodePress endpoint):

- **Zero-code CLI (any framework):** run
  `npx @codepress/design-kit annotate http://localhost:3000 --agent claude`
  (supports `claude`, `codex`, `agy`, or a custom command; `--no-open` skips
  opening a browser tab).
- **Vite dev plugin:** add `designKitAnnotate({ agent: "claude" })` from
  `@codepress/design-kit/vite` to `vite.config.*`. It runs only in `serve`
  (dev) mode and adds zero bytes to `vite build` production output unless both
  `enabled: true` and a remote `endpoint` are explicitly configured.
- **Next.js / React:** wire a dev-only route handler with
  `createNextFixHandler` from `@codepress/design-kit/next` and mount
  `<DesignKitAnnotator />` (via `mountAnnotator` from
  `@codepress/design-kit/annotate` or `getNextAnnotatorScript`) in development,
  or point `endpoint` at a webhook or CodePress cloud endpoint.

Clicking **Send to Fix** writes `.design-kit/redlines/<timestamp>/packet.md`,
`packet.json`, and `step-*.png`, updates `.design-kit/redlines/latest.md`,
adds `/.design-kit/redlines/` to `.gitignore`, and optionally spawns the
configured local agent to fix the annotated steps.
