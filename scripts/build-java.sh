#!/bin/sh
# Builds web/java/prism-web-boot.jar from java/src (pw.web.Boot and
# pw.web.AudioPump). Uses javac if present; or set ECJ=/path/to/ecj.jar to
# compile with the Eclipse compiler on a plain JRE (JAVA=/path/to/java).
set -eu
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
src=$(find java/src -name '*.java')
if [ -n "${ECJ:-}" ]; then
	"${JAVA:-java}" -jar "$ECJ" -8 -nowarn -d "$out" $src
else
	javac --release 8 -d "$out" $src
fi
python3 - "$out" web/java/prism-web-boot.jar <<'PY'
import os, sys, zipfile
src, dst = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as z:
    for root, _, files in sorted(os.walk(src)):
        for f in sorted(files):
            p = os.path.join(root, f)
            info = zipfile.ZipInfo(os.path.relpath(p, src), date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, open(p, "rb").read())
PY
echo "built web/java/prism-web-boot.jar"
