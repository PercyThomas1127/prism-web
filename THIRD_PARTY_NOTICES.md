# Third-party notices

These files are redistributed unmodified under their own licenses. They are not covered
by this project's GPL-3.0 license.

| Path | Component | License |
| --- | --- | --- |
| `web/lwjgl/lwjgl-2.9.3.jar`, `web/lwjgl/lwjgl_util-2.9.3.jar` | [LWJGL](https://github.com/LWJGL/lwjgl) 2.9.3 | BSD-3-Clause, see [`web/lwjgl/LICENSE.lwjgl`](web/lwjgl/LICENSE.lwjgl) |

## Not included: WebAssembly native libraries

`web/wasm-libs/` is **not** in this repository. `scripts/fetch-wasm-libs.sh` downloads it
from [leaningtech/cheerpj-wasm-libs](https://github.com/leaningtech/cheerpj-wasm-libs)
(branch `cheerpj-5.1`). The components there carry their own licenses (BSD-3-Clause, MIT,
LGPL-2.1-or-later for OpenAL Soft, Zlib, FTL or GPL-2.0-or-later for FreeType). cheerpj-gl3
is Leaning Technologies' own library and has no published redistribution license, which is
why none of these files are committed. Anyone hosting this project should check those terms.

`scripts/fetch-wasm-libs.sh` then runs `scripts/patch-openal.py`, which writes a modified
copy of OpenAL Soft (`web/wasm-libs/openal/libopenal-browser.so`) on your machine. The
modification is that script plus `scripts/openal-*.wat`, published here under GPL-3.0; the
result stays under OpenAL Soft's LGPL-2.1-or-later. Anyone hosting the patched library
should point to its source (OpenAL Soft 1.24.3 as built by Leaning Technologies) and to
these scripts.

[CheerpJ](https://cheerpj.com) itself is not bundled: the page loads it from Leaning
Technologies' CDN under its Community license (free for personal and non-commercial
open-source use, with a "Built with CheerpJ" credit).

Minecraft game files are never included: the browser downloads them from Mojang.
