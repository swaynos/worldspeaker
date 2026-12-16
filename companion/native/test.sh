#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/native"
cp -R native/characters "$work/native/"
../tools/node_modules/.bin/esbuild src/test/*.test.mjs --bundle --platform=node --format=esm \
  --outdir="$work/tests" --out-extension:.js=.mjs
node --test "$work"/tests/*.mjs
