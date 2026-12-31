# prism-web

> **Early prototype.** Not affiliated with, or endorsed by, [Prism Launcher](https://prismlauncher.org),
> Mojang Studios or Microsoft. It contains no Prism Launcher code; "Prism-style" describes how it works.
> Not an official Minecraft product.

A Prism-style Minecraft: Java Edition launcher that runs in the browser. It does what
Prism does on desktop (resolve Mojang's version JSON, fetch the client jar, libraries
and assets, build the classpath and arguments), but launches into
[CheerpJ](https://cheerpj.com), a JVM compiled to WebAssembly, instead of a `java` process.

## EULA approach

No Mojang code is in this repo or on the server.

- The **browser** downloads the official `client.jar`, libraries and assets from Mojang,
  verifies each SHA-1 against Mojang's metadata, and stores them in that browser's
  IndexedDB (CheerpJ's `/files/`).
- The jar runs **unmodified**. Only open-source pieces are served:
  - LWJGL 2.9.3 jars (BSD)
  - WebAssembly builds of LWJGL, gl4es, OpenAL, GLFW and libX11 from
    [cheerpj-wasm-libs](https://github.com/leaningtech/cheerpj-wasm-libs), fetched by
    `scripts/fetch-wasm-libs.sh` rather than committed (see THIRD_PARTY_NOTICES.md)
- `libraries.minecraft.net`, `resources.download.minecraft.net` and Maven Central send no
  CORS headers, so `server.py` relays them. The relay is a pass-through and stores nothing.
  `piston-meta`, `piston-data` and `launcher.mojang.com` send `access-control-allow-origin: *`
  and are fetched directly.

This follows the Forge/Fabric/Prism model: ship tooling, not the game. It is not legal
advice.

## Run

```sh
./scripts/fetch-wasm-libs.sh   # once: WebAssembly natives from leaningtech/cheerpj-wasm-libs
python3 server.py              # http://localhost:8000
```

`web/java/prism-web-boot.jar` (the sound pump) is committed. After changing `java/src`, rebuild
it with `scripts/build-java.sh` (needs a JDK, or `ECJ=<ecj.jar> JAVA=<java>`).

Open it in Firefox ≥ 153 or Chrome ≥ 137, pick a version and click **Install & launch**.
For automation, use query parameters: `?version=1.8.9&user=Dev&auto=1&wasmgc=0&sounds=0`.

## Status (2026-12-30, CheerpJ 5.1)

Tested in headless Chromium 161 on an M1 GPU (`--use-angle=gl`), clicking through to a new
singleplayer world. Times are from launch, with files already downloaded.

| Version | Engine | Menu | World | Notes |
| --- | --- | --- | --- | --- |
| **1.21.11** | WasmGC | ✅ ~55 s | ✅ **playable**: normal world joined ~2½ min after the server starts, superflat ~10 s; ~27 fps standing, ~20 fps walking | render distance 2; **sound works** |
| 1.21.11 + Fabric | WasmGC | ✅ ~70 s | ⚠️ joins with Sodium + Lithium + FerriteCore, then Sodium crashes on the first frame | Lithium/FerriteCore alone untested in-world |
| 1.20.1 | WasmGC | ✅ ~60 s | ⏳ spawn generation stalls at 2 % | pre-1.20.5 spawn area is 441 chunks; sound works (menu) |
| 1.8.9 | default | ✅ ~100 s | ❌ crashes ~14 s after join | NPE in `EntityRenderer`; CheerpJ JIT failures |
| 1.12.2 | default | ✅ ~90 s | ⚠️ joins, HUD/sky render, no terrain, then the same NPE | |
| 1.8.9 / 1.12.2 | WasmGC | ❌ stalls after texture atlas (>10 min) | | |
| 26.1–26.2 | WasmGC | untested | | Java 25, LWJGL 3.4.1 |
| 26.3+ | | refused | | LWJGL SDL has no WASM build |

So the version decides the engine: **LWJGL 2 (≤1.12.2) → default engine, LWJGL 3 (1.13+) →
WasmGC**. The upstream examples use WasmGC for LWJGL 3 too.

### What we found

0. **Why normal worlds take ~2½ minutes: strongholds.** On every world load, new or saved,
   the integrated server computes the positions of all 128 strongholds before the first
   chunk can finish (`ChunkGeneratorStructureState.generateRingPositions`, which searches
   the biome noise around each candidate). Nothing caches it.
   - Desktop Java 21 server, same version, one core: 3.9 s to "Done" normally, 0.25 s
     superflat. With `-Xint` (interpreter only): 115 s, and a JFR profile puts **79 % of
     all samples** in the stronghold search (`findBiomeHorizontal` → biome noise).
   - In the browser (same instance, both worlds already generated): superflat joins about
     10 s after the integrated server starts, the normal world 147 s.
   - So CheerpJ runs this code at roughly interpreter speed, and on one core. Desktop
     spreads the 128 searches over every core; in the browser they queue on one.
   - Fixing it means changing what the game does: a Fabric mod could cache the positions
     per world (later loads only), or a separate server could do it (multiplayer). Vanilla
     can't be changed by the launcher. Superflat worlds avoid it today.

1. **LWJGL 2 in-world crash (1.8.9 and 1.12.2).** It's deterministic, at the first in-world
   frames: an NPE in `EntityRenderer` (`updateCameraAndRender → renderWorld → … → getFOVModifier`
   region). Just before it, CheerpJ prints `JIT failure - please report a bug` for
   `NetHandlerPlayClient.handleChunkData`, `handleSpawnMob`, `handleEntity*` and the
   server's `processPlayer`. Hypothesis: chunk data is decoded wrongly, so block-state
   lookups return `null`. That would explain why 1.12.2 shows the sky and HUD but no
   terrain. This needs a report to Leaning Tech with the JIT-failure list; it's not fixable
   in the launcher. (Names decoded with the community MCP 1.8.9 / 1.12.2 SRG mappings from
   maven.minecraftforge.net.)
2. **1.17+ integrated server crash: fixed.** `InternalError: Flight Recorder is not supported
   on this VM`. Minecraft enables JFR when `jdk.jfr` is in the boot layer, and CheerpJ ships
   the module without JFR. The launcher now sets `jdk.module.limitmods` (= `--limit-modules`)
   to a set without `jdk.jfr`. The game isn't modified.
3. **Performance ceiling.** CheerpJ runs all Java threads on the page's one JS thread. The
   browser sits at exactly 100 % of one core while a world loads.
   - **1.20.5+ is what makes worlds usable.** Before 1.20.5 the integrated server prepares
     a 21×21-chunk spawn area before you can play; 1.20.5 shrank it to a handful of
     chunks. 1.21.11 joins in ~2 min; 1.20.1 never gets past a few percent.
   - The ~2 min is the same for new and saved worlds (123 s ± 1 s in five runs) and is
     real CPU work, not a timeout: the CPU profile is busy CheerpJ-compiled Java with no
     idle time or network. `max.bg.threads=1` and Lithium don't change it. CheerpJ can't
     sample other threads' stacks (`getStackTrace()` returns nothing), and compiled
     methods appear as `J_<hex>` in the browser profiler, so finding the hot code needs
     another approach.
   - **Sodium crashes** on the first in-world frame: `cheerpj-gl3: glBindFragDataLocation is
     not implemented` (WebGL2 has no equivalent). Iris needs Sodium. The launcher warns
     before adding either.
   - First launch writes an `options.txt` tuned for the browser (render distance 2, fast
     graphics, no clouds, 30 fps cap, onboarding screens skipped), unless the instance
     setting is off or the file already exists.
4. **Sound: works on LWJGL 3 (1.13+) with the WasmGC engine.** Tested in game on 1.21.11
   and 1.20.1, and with a test program on LWJGL 3.2.2, 3.3.1 and 3.3.3. How it works:
   - CheerpJ's OpenAL Soft build has no audio backend that reaches the browser (only
     `null` and `loopback`). `scripts/patch-openal.py` patches it, at fetch time, so
     `alcOpenDevice` returns a **loopback device** that renders only when asked.
   - The patch also replaces WebAssembly instructions CheerpJ's JIT rejects or miscompiles
     (`f32.abs`/`f64.abs` compile to a trap; `i64.ctz`/`clz`/`rem`, `copysign`, `nearest`,
     `f32.convert_i64_u`, 8-bit atomic exchange are rejected) with exact equivalents. The
     patched library renders a test tone bit-for-bit identical to desktop OpenAL Soft.
   - Destroying a context or closing a device would hang forever (CheerpJ never wakes the
     native thread OpenAL joins), so the patched calls leave them allocated. That leaks
     1–2 MB each time the game restarts its sound engine.
   - `pw.web.Boot` (java/src) starts `pw.web.AudioPump`, which renders 1024-frame blocks
     with `alcRenderSamplesSOFT` and hands them to `web/js/game-audio.js`, which schedules
     them with Web Audio. It keeps ~150 ms queued (`-Dpw.audio.latency=`); the queue grows
     a little after an underrun.
   - Browsers block audio until the page gets a click or key press. Until then the audio is
     discarded in real time, so nothing piles up.
   - **Not on the default engine:** the pump managed one block every few seconds there, so
     the launcher plays silently and says why. LWJGL 2 versions (≤1.12.2) have no sound.
5. **Shaders (gl4es):** GLSL ES 1.00 rejects non-constant loop bounds, so `blur.fsh` and
   `entity_outline` fail to compile. The game copes.
6. **"Modded" / "Jar signature invalidated"** in the title and crash reports: CheerpJ
   doesn't verify jar signatures. The jar *is* unmodified (SHA-1 checked).
7. **Install stall: likely fixed.** A 1.20.1 install with sounds (735 MB, 3,645 files) once
   stopped at 3,457 files with no error. Downloads had no timeout, so one hung request
   blocked the install forever. Each download now aborts after 30 s without data and
   retries up to 4 times; progress is saved every 5 s, so a reload resumes; duplicate
   asset paths are written once.
8. **Game HTTP calls go through `fetch()`.** CheerpJ turns the game's Java HTTP requests into
   browser `fetch()` calls, so hosts without CORS headers were blocked: profile lookups
   (skins) on `sessionserver.mojang.com` and chat keys / player attributes on
   `api.minecraftservices.com`. `js/game-net.js` rewrites those two to the relay before
   CheerpJ loads. Realms (`pc.realms.minecraft.net`) is still blocked.

## Accounts

Implemented in `web/js/auth.js`, as the same chain Prism uses:
MSA (auth code + PKCE, popup) → Xbox Live → XSTS → `login_with_xbox` → entitlements → profile.

- Microsoft and Xbox endpoints allow CORS and are called from the browser.
  `api.minecraftservices.com` does not, so it goes through `/relay/mcapi/`. The relay
  forwards headers and body, passes error bodies through, stores and logs nothing (log lines
  show only the path). **A hosted relay would still briefly see users' Minecraft tokens.**
  That's unavoidable without CORS from Mojang, and users would need to be told.
- No ownership → the game starts with `--demo` (or the `is_demo_user` feature), like the
  official launcher. No sign-in → offline dev mode, **localhost only**.
- The refresh token sits in `localStorage` for this origin. That's fine for a dev tool; a
  hosted build should reconsider.

**Setup:** the repo's `web/js/config.js` contains this project's Azure app ID, which Mojang
has approved for Minecraft services. Running your own fork or domain? Register your own app:
1. Azure (Entra ID → App registrations): *Personal Microsoft accounts only*, platform
   **Single-page application**, redirect URI `<your origin>/auth.html`.
2. Put its Application (client) ID in `web/js/config.js`.
3. Ask Mojang to approve the ID: https://aka.ms/mce-reviewappid. Until then
   `login_with_xbox` returns 403, and the page says so.

### Still to do

- Report the JIT failures, with a minimal repro, to Leaning Tech (Discord).
- Stronghold cache mod (Fabric) for faster loads of saved worlds; try 26.1/26.2.
- Sound in a real (non-headless) browser tab, and on 1.13–1.18 in game.
- Report the Sodium `glBindFragDataLocation` gap to Leaning Tech.
- **Multiplayer** needs a WebSocket↔TCP relay or CheerpJ's Tailscale networking.
  The session-server join call is already relayed.
- Launcher features still to port from Prism: Quilt, `.mrpack` import.

### CheerpJ notes learned the hard way

- `/app/` needs HTTP Range support; `server.py` implements it.
- Writing to `/files/a/b/c` fails unless the directories exist. Use
  `cheerpOSCreateDir(path, {}, 0o755, cb)` (undocumented, one level at a time).
  `java.io.File.mkdirs()` via library mode also works, but not under WasmGC.
- `cjFileBlob()` returns `null` for missing files rather than throwing.
- LWJGL 2 centres its window on the reported desktop mode (1024×768), whatever size
  `cheerpjCreateDisplay` gets. `.cjWindow { left: 0; top: 0 }` fixes it.
- `javaProperties` are applied before module bootstrap, so `jdk.module.limitmods` works.
- LWJGL 2's `AL.create()` NPEs when `java.library.path` is unset, and its `File.exists()`
  checks can't see files on `/app/`.
- JavaScript natives on the WasmGC engine get **only primitive arguments** (arrays and
  strings arrive as `undefined`, and there is no `lib` first argument), and an **`async`
  native's return value reaches Java as 0**. Plain (non-async) functions return correctly.
  The audio bridge passes samples as ints, 250 per call.
- Java Sound offers no `SourceDataLine` for PCM.
- `Thread.isAlive()` is false for the main thread.
- The native WasmJIT compiles `f32.abs`/`f64.abs` to a trap, rejects several other
  opcodes, doesn't zero-initialise locals, and ignores later writes to a library's
  appended globals. See `scripts/patch-openal.py`.
- Headless Chromium uses the real GPU with `--use-angle=gl`; SwiftShader is several times
  slower.

## Features

- **Instances**: each is a version, an optional mod loader, a mod list and settings
  (engine, Java runtime, sounds, extra JVM properties and game arguments). Copy and delete.
- **Version picker** with release/snapshot/alpha-beta filters and a compatibility note per version.
- **Fabric** loader profiles from meta.fabricmc.net, merged over the vanilla version.
- **Mods from Modrinth**: search filtered by game version and loader, required dependencies
  added automatically, enable/disable, update check. Jars are cached by SHA-1 in
  `/files/mods-cache/` and passed to Fabric with `-Dfabric.addMods`.
- **The game opens in its own tab** (`about:blank` by default, or a normal tab in Settings),
  full window. CheerpJ can only start once per page, so the launcher never starts it; the game
  page installs and runs.
- **Accounts**: Microsoft sign-in, or offline dev mode on localhost.

- **Browser-friendly first-launch options** (per-instance setting, on by default).
- **Known-broken mod warnings** (currently Sodium and Iris).
- **Resumable installs** with stall timeouts and retries.

## Layout

```
server.py              dev server: static + Range, pass-through relay, /log
scripts/               fetch-wasm-libs.sh (also patches OpenAL), patch-openal.py,
                       wasmpatch.py, openal-*.wat/.wasm, build-java.sh, gen-webaudio.py
java/src/pw/web/       Boot + AudioPump (browser sound), built into web/java/
web/js/game-audio.js   Web Audio side of the sound bridge
web/index.html         launcher UI (app.css, js/app.js)
web/play.html          game page (js/play.js)
web/auth.html          OAuth redirect target (popup)
web/js/store.js        instances + settings (localStorage)
web/js/launch.js       identity, loader, engine, install, run
web/js/meta.js         Mojang manifest / version JSON / rules / arguments
web/js/runtime.js      version → engine, CheerpJ Java version, wasm natives
web/js/install.js      download plan, SHA-1 check, writes into CheerpJ /files/
web/js/options.js      first-launch options.txt
web/js/game-net.js     routes the game's Mojang API calls through the relay
web/js/loaders.js      Fabric
web/js/modrinth.js     Modrinth search, dependency resolution, updates
web/js/auth.js         Microsoft → Xbox → Minecraft sign-in
web/js/config.js       msaClientId
web/lwjgl/             LWJGL 2.9.3 jars
web/wasm-libs/         WebAssembly natives (fetched, not committed)
```

## License

The launcher code (`server.py`, `scripts/`, `java/`, `web/*.html`, `web/js/`) is licensed under the
[GNU GPL v3.0](LICENSE). Bundled third-party files keep their own licenses; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Minecraft is a trademark of Mojang Studios. This project downloads the game from Mojang's
servers for players who accept the [Minecraft EULA](https://www.minecraft.net/eula) and
does not distribute any of its files.
