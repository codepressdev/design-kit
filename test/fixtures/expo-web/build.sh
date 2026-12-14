#!/usr/bin/env bash
# Rebuilds ./build (an `expo export --platform web` of this fixture) in a
# scratch copy, so nothing is installed into the repository. Needs network
# for the install. The tests serve ./build as it is; they never run Expo.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/design-kit-expo-fixture.XXXXXX")"
trap 'rm -rf "$work"' EXIT
cp -R "$here/." "$work/"
rm -rf "$work/build"
cd "$work"
# The manifest is package.fixture.json in the repository, so the workspace
# never resolves react-native-web or expo from it.
mv package.fixture.json package.json
printf 'packages: []\nnodeLinker: hoisted\n' > pnpm-workspace.yaml
pnpm install --silent
EXPO_NO_TELEMETRY=1 pnpm exec expo export --platform web --output-dir out
rm -rf "$here/build"
cp -R out "$here/build"
