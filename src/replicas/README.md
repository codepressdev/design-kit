# Built-in replicas

Close web replicas of native-only React Native components, used by
`design-kit capture components --interactive` in place of the labelled
placeholder a native package's export renders by default.

A replica for export `<Export>` of package `<package>` lives at
`<package>/<Export>.web.tsx` (or `.web.ts`, `.web.jsx`, `.web.js`) in this
folder; a scoped package keeps its scope folder (`@scope/name/<Export>.web.tsx`).
Its default export (or the export named `<Export>`) stands in for the real
one. A project's own `.design-kit/replicas/<package>/<Export>.web.tsx` wins
over the file here. The default export of a package is `default.web.tsx`.

None ship yet.
