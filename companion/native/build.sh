set -eu
cd "$(dirname "$0")"
node ../../tools/compat/generate-companion-facts.mjs
node ../../tools/abilities/generate-ability-contracts.mjs
node ../../tools/unicode/generate-public-body-unicode.mjs --openclaw
../../tools/node_modules/.bin/esbuild ../src/native.mjs --bundle --platform=node --format=esm --packages=external --outfile=dist/native.mjs
mkdir -p compatibility
cp ../compatibility/*.json compatibility/
npm pack --silent
