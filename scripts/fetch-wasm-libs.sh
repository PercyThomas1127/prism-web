#!/usr/bin/env bash
# Downloads the prebuilt WebAssembly native libraries (LWJGL, gl4es, OpenAL, GLFW,
# libX11, FreeType, cheerpj-gl3) from Leaning Technologies' cheerpj-wasm-libs repo
# into web/wasm-libs/. They are fetched rather than committed because cheerpj-gl3
# has no published redistribution license.
# The binaries must match the CheerpJ version loaded by web/index.html (5.1).
set -euo pipefail
BRANCH="${1:-cheerpj-5.1}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/web/wasm-libs"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

git clone --quiet --depth 1 --branch "$BRANCH" https://github.com/leaningtech/cheerpj-wasm-libs.git "$TMP/libs"
mkdir -p "$DEST"
for d in lwjgl2 gl4es gl3 openal glfw x11 freetype lwjgl-3.2.2 lwjgl-3.3.2 lwjgl-3.4.1; do
	rm -rf "${DEST:?}/$d"
	cp -r "$TMP/libs/$d" "$DEST/$d"
done
cp "$TMP/libs/README.md" "$DEST/README.upstream.md"
echo "Fetched cheerpj-wasm-libs ($BRANCH, $(git -C "$TMP/libs" rev-parse --short HEAD)) into web/wasm-libs/"
