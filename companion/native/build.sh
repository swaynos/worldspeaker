set -eu
cd "$(dirname "$0")"
# A distributable native archive must never permit the local-development override.
WORLDSPEAKER_CANDIDATE_BUILD=true node ../../tools/compat/generate-companion-facts.mjs
node ../../tools/abilities/generate-ability-contracts.mjs
node ../../tools/unicode/generate-public-body-unicode.mjs --openclaw
../../tools/node_modules/.bin/esbuild ../src/native.mjs --bundle --platform=node --format=esm --packages=external --outfile=dist/native.mjs
mkdir -p compatibility
cp ../compatibility/*.json compatibility/
# Normalize only the public distribution, never source or private deployment files.
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
cp -R package.json openclaw.plugin.json characters dist compatibility "$stage/"
find "$stage" -type f -exec chmod 0644 {} +
(umask 022; npm pack --ignore-scripts --silent "$stage")
