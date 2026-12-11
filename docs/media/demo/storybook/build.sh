#!/usr/bin/env bash
# Builds this Storybook into ./storybook-static from a scratch copy, so
# nothing is installed into the repository. Needs network for the install.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/design-kit-readme-sb.XXXXXX")"
trap 'rm -rf "$work"' EXIT
cp -R "$here/." "$work/"
cd "$work"
rm -rf storybook-static design-kit
printf 'packages: []\nallowBuilds:\n  esbuild: true\n' > pnpm-workspace.yaml
pnpm install --silent
pnpm exec storybook build --quiet --disable-telemetry -o "$work/out"
rm -rf "$here/storybook-static"
cp -R "$work/out" "$here/storybook-static"
