// Picks the browser runtime for a Minecraft version: CheerpJ's Java version,
// the WebAssembly native libraries, and any jar substitutions.
// This replaces the "extract natives-linux jars + pick a JRE" step on desktop.

import { parseName, rulesAllow } from './meta.js';

const WASM = '/app/wasm-libs/';
const CHEERPJ_JAVA = [8, 11, 17, 21, 25];
// Everything Minecraft and its libraries need, minus jdk.jfr. java.se pulls in
// the standard java.* modules; the jdk.* ones are used by Netty/LWJGL
// (Unsafe), resource packs (zipfs), TLS and locales.
const LIMIT_MODULES = 'java.se,jdk.unsupported,jdk.zipfs,jdk.crypto.ec,jdk.charsets,jdk.localedata,jdk.net';

function cheerpjJava(major) {
	return CHEERPJ_JAVA.find((v) => v >= (major ?? 8)) ?? null;
}

function lwjgl3Natives(dir, suffix, modules) {
	const lib = (name) => `liblwjgl${name ? '_' + name : ''}${suffix}.so`;
	const libraries = {
		[lib('')]: `${WASM}${dir}/${lib('')}`,
		[lib('opengl')]: `${WASM}${dir}/${lib('opengl')}`,
		[lib('stb')]: `${WASM}${dir}/${lib('stb')}`,
		[lib('tinyfd')]: `${WASM}${dir}/${lib('tinyfd')}`,
		[`libglfw${suffix}.so`]: `${WASM}glfw/libglfw.so`,
		[`libopenal${suffix}.so`]: `${WASM}openal/libopenal.so`,
		'libX11.so.6': `${WASM}x11/libX11.so`,
		'libGL.so.1': `${WASM}gl3/libgl3.so`
	};
	if (modules.has('lwjgl-freetype')) libraries['libfreetype.so'] = `${WASM}freetype/libfreetype.so`;
	return libraries;
}

/**
 * @returns {{ ok: boolean, reason?: string, java: number, libraries: object,
 *   javaProperties: string[], extraJars: string[], dropLibrary: (lib) => boolean,
 *   label: string }}
 */
export function pickRuntime(version, { wasmGC = false } = {}) {
	const libs = version.libraries.filter((l) => rulesAllow(l.rules)).map((l) => parseName(l.name));
	const lwjgl = libs.filter((n) => n.g === 'org.lwjgl' || n.g === 'org.lwjgl.lwjgl');
	const core = lwjgl.find((n) => n.a === 'lwjgl' && !n.c);
	const modules = new Set(lwjgl.filter((n) => !n.c).map((n) => n.a));
	const java = cheerpjJava(version.javaVersion?.majorVersion);

	const base = { ok: true, java, javaProperties: [], extraJars: [], libraries: {}, nativeFiles: [] };
	if (!java) return { ...base, ok: false, reason: `Java ${version.javaVersion?.majorVersion} is newer than CheerpJ supports` };
	if (!core) return { ...base, ok: false, reason: 'No LWJGL found in this version (pre-LWJGL or unusual JSON)' };

	const [maj, min] = core.v.split(/[.-]/).map(Number);

	if (maj === 2) {
		// Use the official LWJGL 2.9.3 jars that match the wasm natives build,
		// in place of Mojang's 2.9.4 nightly.
		return {
			...base,
			lwjgl: 2,
			label: `LWJGL ${core.v} → 2.9.3 (wasm) + gl4es`,
			// LWJGL 2's AL.create() tokenizes java.library.path (NPE if unset), keeps
			// the entries where File.exists(<dir>/libopenal.so), then dlopen()s that
			// path. File.exists() is false on the /app/ HTTP mount, so the library
			// is copied into /files/natives/ at install time.
			javaProperties: ['java.library.path=/files/natives'],
			nativeFiles: wasmGC ? [{ url: `/wasm-libs/openal/libopenal.so`, path: '/files/natives/libopenal.so' }] : [],
			extraJars: ['/app/lwjgl/lwjgl-2.9.3.jar', '/app/lwjgl/lwjgl_util-2.9.3.jar'],
			libraries: {
				'liblwjgl.so': `${WASM}lwjgl2/liblwjgl.so`,
				'libGL.so.1': `${WASM}gl4es/libgl4es.so`,
				// The default engine's WasmJIT can't compile libopenal.so (opcode 0xa6,
				// f64.copysign) and hangs the sound thread, so only offer it on WasmGC.
				...(wasmGC ? { 'libopenal.so': `${WASM}openal/libopenal.so` } : {})
			},
			dropLibrary: (n) => n.g === 'org.lwjgl.lwjgl'
		};
	}

	if (maj === 3) {
		if (modules.has('lwjgl-sdl') && !modules.has('lwjgl-glfw')) {
			return { ...base, ok: false, reason: 'This version uses LWJGL SDL instead of GLFW; there is no WebAssembly SDL build yet' };
		}
		const table = { 2: ['lwjgl-3.2.2', '32'], 3: ['lwjgl-3.3.2', ''], 4: ['lwjgl-3.4.1', ''] };
		const pick = table[min];
		if (!pick) return { ...base, ok: false, reason: `No WebAssembly build for LWJGL ${core.v}` };
		return {
			...base,
			lwjgl: 3,
			label: `LWJGL ${core.v} → ${pick[0]} natives (wasm) + cheerpj-gl3`,
			libraries: lwjgl3Natives(pick[0], pick[1], modules),
			// With sounds on, this library name maps to the patched OpenAL
			// (scripts/patch-openal.py) and pw.web.AudioPump plays its output.
			audio: { library: `libopenal${pick[1]}.so`, path: `${WASM}openal/libopenal-browser.so` },
			javaProperties: [
				// No jemalloc build: drop the jar so LWJGL uses the system allocator.
				'org.lwjgl.system.allocator=system',
				// Minecraft 1.17+ uses Java Flight Recorder when the jdk.jfr module is
				// present. CheerpJ ships the module but not JFR itself ("Flight Recorder
				// is not supported on this VM"), which kills the integrated server.
				// Equivalent of `--limit-modules`: boot without jdk.jfr.
				...(java >= 11 ? [`jdk.module.limitmods=${LIMIT_MODULES}`] : [])
			],
			dropLibrary: (n) => n.a === 'lwjgl-jemalloc'
		};
	}

	return { ...base, ok: false, reason: `Unrecognised LWJGL version ${core.v}` };
}

/**
 * The engine a version should use when the instance says "auto". Tested:
 * LWJGL 2 versions stall after the texture atlas on WasmGC but reach the
 * menu on the default engine; LWJGL 3 versions need WasmGC (as upstream's
 * examples use it).
 */
export function autoEngine(version) {
	return pickRuntime(version).lwjgl === 3 ? 'wasmgc' : 'default';
}

// 1.20.5 (released 2024-04-23) shrank the spawn area the integrated server
// prepares before you can play from 441 chunks to a handful, which is what
// makes worlds usable on CheerpJ's single thread.
const SMALL_SPAWN = Date.parse('2024-04-23T00:00:00Z');

/** Short compatibility summary for the UI. */
export function compatibility(version) {
	const rt = pickRuntime(version);
	if (!rt.ok) return { ok: false, level: 'bad', text: rt.reason };
	if (rt.lwjgl === 2)
		return { ok: true, level: 'warn', text: 'LWJGL 2: menus work; worlds crash on entry (CheerpJ JIT bug); no sound' };
	if (Date.parse(version.releaseTime) >= SMALL_SPAWN)
		return { ok: true, level: 'ok', text: 'Playable: normal worlds take ~2½ min to load (superflat ~10 s), ~20–30 fps, sound works (tested on 1.21.11)' };
	return { ok: true, level: 'warn', text: 'Menus work; new worlds stall while preparing the spawn area (pre-1.20.5 spawn size). Try 1.21+' };
}
