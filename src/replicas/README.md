# Built-in replicas

Close web replicas of native-only React Native components, used by
`design-kit capture components --interactive` in place of the labelled
placeholder a native package's export renders by default, and in place of
the web fallback of a package that has one.

A replica for export `<Export>` of package `<package>` lives at
`<package>/<Export>.web.tsx` (or `.web.ts`, `.web.jsx`, `.web.js`) in this
folder. A scoped package drops its `@` here (`@scope/name` lives in
`scope/name/`), as this repository refuses `@` in tracked source paths
(`scripts/check_signing_key_defaults.py`); a project's own replicas keep
the package name as it is (`@scope/name/<Export>.web.tsx`).
Its default export (or the export named `<Export>`) stands in for the real
one. A project's own `.design-kit/replicas/<package>/<Export>.web.tsx` wins
over the file here. The default export of a package is `default.web.tsx`.
`react-native/` holds the opt-in iOS looks of `Switch` and `ActivityIndicator`
(`components.reactNativeReplicas`).

Each replica draws the iOS look by default, in light and dark (it follows
`prefers-color-scheme`), and the Android look when the build sets
`components.replicaPlatform: "android"` (it reads
`globalThis.__CP_REPLICA_PLATFORM__`). It takes the real component's props
that change its look and ignores the rest. `_shared/` holds what several
replicas draw with: the iOS and Material palettes, the header bar, the blur
and the video frame.

## How close each one is

`<Export>.check.json` beside a replica records its checks against iOS
simulator screenshots (`test/fixtures/replica-references`, light and dark):
the percent of pixels that differ, and the hash of the replica's source it
was taken from. The kit reads it into `components.json`, so a replica edited
since its check reads `unchecked`. After changing a replica (or a file in
`_shared/`), run

```bash
node scripts/check-replicas.mjs        # every case, rewrites the check.json files
node scripts/check-replicas.mjs --only expo-blur --no-write   # one case, side by side in $TMPDIR
```

and look at the side-by-side PNGs it writes. `test/browser/replicas.test.mjs`
runs the same checks. `react-native-maps` has no check.json: an offline
drawing cannot match a real place's streets, so the map is "approximated" and
stays `unchecked`. The Android looks have no emulator screenshots and are
`unchecked` too.

A check passes at 12% or less. The worst built-in scores 5.5% on macOS
(the date picker wheel, dark) and 7.6% on Linux, where Chromium draws the
text in DejaVu Sans instead of SF; text edges are most of every score. 12%
leaves 4 points for a font change on the runner. A wrong component scores far
above it: `BlurView` against the segmented control's reference scores 99%,
and the offline map 73-77%.

## References

`test/fixtures/replica-references/cases.json` lists each case: the replica,
its props, its canvas size in points, and the UIKit view the reference app
(`app/`, a UIKit app and a UI test in an Xcode project) draws for it.
`node scripts/replica-references.mjs` retakes every screenshot on the iOS
simulator (macOS with Xcode), cropped to the canvas at 2x. The video case
runs through the UI test, which taps the player so its controls show.
