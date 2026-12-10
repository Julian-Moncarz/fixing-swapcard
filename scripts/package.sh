#!/usr/bin/env bash
# Builds two zips in dist/:
#   calmercard.zip        files inside a calmercard/ folder: unzip, then "Load unpacked" that folder
#   calmercard-store.zip  files at the zip root, as the Chrome Web Store requires
set -euo pipefail
cd "$(dirname "$0")/.."
# A release must pass the tests: among them, that manifest.json and src/core.js agree on the version.
node --test
mkdir -p dist
rm -f dist/calmercard.zip dist/calmercard-store.zip
rm -rf dist/calmercard && mkdir -p dist/calmercard
cp -R manifest.json src icons LICENSE PRIVACY.md dist/calmercard/
# The self-test is for test builds only (scripts/build-bundle.mjs).
rm -f dist/calmercard/src/selftest.js
(cd dist && zip -qr calmercard.zip calmercard -x '*.DS_Store')
(cd dist/calmercard && zip -qr ../calmercard-store.zip . -x '*.DS_Store')
rm -rf dist/calmercard
echo "dist/calmercard.zip dist/calmercard-store.zip"
