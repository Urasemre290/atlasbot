#!/usr/bin/env bash
# Prepares everything the Android app needs:
#   1. builds the control panel (dist/)
#   2. bundles the server into one file (server.mjs) that the app runs with Node 18
#   3. copies the Baileys WebAssembly files and the fonts
#   4. downloads the nodejs-mobile libnode.so for arm64 devices
# Run from anywhere:  bash android/scripts/prepare-android.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

NODEJS_MOBILE_VERSION="v18.20.4"
ASSETS_DIR="$ROOT/android/app/src/main/assets/atlas"
JNI_DIR="$ROOT/android/app/src/main/jniLibs/arm64-v8a"

if [ ! -d node_modules ]; then
  npm ci
fi
npm run build

rm -rf "$ASSETS_DIR"
mkdir -p "$ASSETS_DIR/assets/fonts" "$ASSETS_DIR/wasm"

./node_modules/.bin/esbuild server.ts \
  --bundle --platform=node --format=esm --target=node18 \
  --external:vite --external:@vitejs/devtools \
  --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" \
  --outfile="$ASSETS_DIR/server.mjs" --log-level=warning

cp -r dist "$ASSETS_DIR/dist"
cp server/assets/fonts/NotoSans-*.ttf "$ASSETS_DIR/assets/fonts/"
cp node_modules/baileys-core/dist/wasm/*.wasm "$ASSETS_DIR/wasm/"
cp android/scripts/bootstrap.mjs "$ASSETS_DIR/bootstrap.mjs"
# Changes on every build; the app copies the files again only when this changes.
date +%s > "$ASSETS_DIR/VERSION"

mkdir -p "$JNI_DIR"
TMP_ZIP="$(mktemp)"
curl -fsSL -o "$TMP_ZIP" \
  "https://github.com/nodejs-mobile/nodejs-mobile/releases/download/${NODEJS_MOBILE_VERSION}/nodejs-mobile-${NODEJS_MOBILE_VERSION}-android.zip"
unzip -o -j -q "$TMP_ZIP" "bin/arm64-v8a/libnode.so" -d "$JNI_DIR"
rm -f "$TMP_ZIP"

echo "Android assets ready:"
du -sh "$ASSETS_DIR" "$JNI_DIR/libnode.so"
