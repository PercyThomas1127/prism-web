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

# OpenAL Soft as shipped can't run its mixer on CheerpJ and has no playback
# backend; scripts/patch-openal.py fixes both (see that script). The patch was
# made and tested against this exact build.
TESTED_OPENAL=bd3a0a5d6192116c2e165b1095f55c21a8f72f491e13c45179748612778c25c1
got=$(sha256sum "$DEST/openal/libopenal.so" | cut -d' ' -f1)
if [ "$got" != "$TESTED_OPENAL" ]; then
	echo "Warning: libopenal.so differs from the build the audio patch was tested with ($got)" >&2
fi
python3 "$ROOT/scripts/patch-openal.py" "$DEST/openal/libopenal.so" "$DEST/openal/libopenal-browser.so"
echo "Fetched cheerpj-wasm-libs ($BRANCH, $(git -C "$TMP/libs" rev-parse --short HEAD)) into web/wasm-libs/"
