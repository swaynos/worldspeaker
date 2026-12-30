#!/bin/sh
# Run from the Worldspeaker repository root.
set -eu
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
destination=${1:-build/administration}
mkdir -p "$stage/dist" "$destination"
tools/node_modules/.bin/esbuild companion/src/administration/plugin.mjs \
  --bundle --platform=node --format=esm --external:openclaw \
  --metafile="$stage/bundle.json" --outfile="$stage/dist/plugin.mjs"
node tools/administration/check-package-bundle.mjs "$stage/bundle.json" "$stage/dist/plugin.mjs"
cp companion/administration/package.json companion/administration/openclaw.plugin.json "$stage/"
npm pack --ignore-scripts --silent --pack-destination "$destination" "$stage"
