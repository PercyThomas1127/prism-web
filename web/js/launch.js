// Launches an instance in this page: resolve version (+ loader), pick engine
// and natives, install files into CheerpJ /files/, run the main class.
// CheerpJ can only be initialised once per page, which is why the game runs in
// its own page (play.html) rather than inside the launcher.

import { gameArguments, getManifest, getVersion } from './meta.js';
import { autoEngine, pickRuntime } from './runtime.js';
import { LAYOUT, install, mkdirs, plan, readFile, storageInfo, writeFile } from './install.js';
import { performanceOptions } from './options.js';
import { currentAccount, dashedUUID } from './auth.js';
import { applyFabric } from './loaders.js';
import { getSettings, parseJvmProps } from './store.js';
import { createGameAudio } from './game-audio.js';

const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
const mb = (n) => (n / 1e6).toFixed(1) + ' MB';
const BOOT_JAR = '/app/java/prism-web-boot.jar';

/** Whether the version's arguments have Quick Play for singleplayer (1.20+). */
function supportsQuickPlay(version) {
	return (version.arguments?.game ?? []).some((a) => typeof a === 'object' && a.rules?.some((r) => r.features?.is_quick_play_singleplayer));
}

/**
 * Adds WebGL's powerPreference to the contexts the page creates from now on.
 * CheerpJ draws with a WebGL2 context on an OffscreenCanvas; this is the
 * browser's hint for which GPU to use on machines that have two.
 */
function preferGPU(powerPreference) {
	for (const C of [globalThis.OffscreenCanvas, globalThis.HTMLCanvasElement]) {
		if (!C) continue;
		const orig = C.prototype.getContext;
		C.prototype.getContext = function (type, attrs, ...rest) {
			if (type === 'webgl2' || type === 'webgl') attrs = { ...(attrs ?? {}), powerPreference };
			return orig.call(this, type, attrs, ...rest);
		};
	}
}

// Offline-mode UUID derived from the name (dev only; signed-in launches use
// the account's profile UUID).
async function offlineUUID(name) {
	const h = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode('OfflinePlayer:' + name)));
	h[6] = (h[6] & 0x0f) | 0x50;
	h[8] = (h[8] & 0x3f) | 0x80;
	const x = Array.from(h.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
	return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/** Who the game runs as: a Microsoft account, demo mode, or (localhost only) offline. */
export async function resolveIdentity(log) {
	let acc = null;
	try {
		acc = await currentAccount();
	} catch (e) {
		log(`Couldn't refresh the Microsoft sign-in: ${e.message}`, 'error');
	}
	if (acc) {
		const demo = !(acc.owns && acc.profile);
		if (demo) log("This account doesn't own Minecraft: Java Edition (or has no profile yet): starting in demo mode");
		return {
			name: acc.profile?.name ?? 'Player',
			uuid: acc.profile ? dashedUUID(acc.profile.id) : await offlineUUID('Player'),
			token: acc.mcToken,
			xuid: acc.xuid,
			userType: 'msa',
			demo
		};
	}
	if (!LOCAL) throw new Error('Sign in with a Microsoft account to play');
	const name = getSettings().offlineName || 'Player';
	log(`Offline dev mode as "${name}" (localhost only)`);
	return { name, uuid: await offlineUUID(name), token: '0', xuid: '0', userType: 'legacy', demo: false };
}

/**
 * @param inst instance from store.js
 * @param ui { log(msg, level), progress({done,total,files,count}|null), display: HTMLElement, beforeRun() }
 */
export async function launchInstance(inst, ui) {
	const { log } = ui;
	const who = await resolveIdentity(log);

	log(`Fetching Minecraft ${inst.version} metadata`);
	let version = await getVersion(await getManifest(), inst.version);
	if (inst.loader === 'fabric') {
		log('Applying Fabric loader profile');
		version = await applyFabric(version, inst.loaderVersion);
		log(`Fabric loader ${version.loader.version}`);
	}

	const engine = inst.engine === 'auto' ? autoEngine(version) : inst.engine;
	const wasmGC = engine === 'wasmgc';
	const runtime = pickRuntime(version, { wasmGC });
	if (!runtime.ok) throw new Error(`Minecraft ${inst.version} can't run in the browser yet: ${runtime.reason}`);
	if (inst.java !== 'auto') runtime.java = Number(inst.java);
	log(`Runtime: CheerpJ Java ${runtime.java}, ${wasmGC ? 'WasmGC' : 'default'} engine, ${runtime.label}`);

	const mods = inst.loader === 'fabric' ? inst.mods : [];
	const p = await plan(version, runtime, { sounds: inst.sounds, mods });

	const javaProperties = [...runtime.javaProperties, ...(version.loader?.jvmProps ?? []), ...parseJvmProps(inst.jvmProps)];
	if (p.modPaths.length) javaProperties.push(`fabric.addMods=${p.modPaths.join(':')}`);
	let mainClass = version.mainClass;
	const preArgs = [];
	const natives = {};
	const classpath = [...p.classpath];
	if (inst.sounds && runtime.audio && !wasmGC) {
		// Tested: on the default engine the pump renders only a block every few
		// seconds, so the game would play in stutters.
		log('Sound needs the WasmGC engine; playing silently (set the engine to Automatic or WasmGC)', 'error');
	} else if (inst.sounds && runtime.audio) {
		// Sound: the patched OpenAL gives the game a loopback device, and
		// pw.web.Boot starts a thread that plays it through Web Audio.
		runtime.libraries[runtime.audio.library] = runtime.audio.path;
		const audio = createGameAudio();
		Object.assign(natives, audio.natives);
		globalThis.gameAudioState = audio.state; // for the console / tests
		javaProperties.push('pw.audio=true');
		classpath.unshift(BOOT_JAR);
		preArgs.push(mainClass);
		mainClass = 'pw.web.Boot';
	}

	if (inst.gpu && inst.gpu !== 'default') {
		preferGPU(inst.gpu);
		log(`Asking the browser for the ${inst.gpu === 'low-power' ? 'low-power' : 'high-performance'} GPU`);
	}
	await cheerpjInit({ version: runtime.java, wasmGC, enableX11: true, libraries: runtime.libraries, javaProperties, natives, status: 'none' });

	if (p.skippedSounds) log(`Skipping ${mb(p.skippedSounds)} of sound assets (enable sounds in the instance settings)`);
	if (mods.length) log(`${p.modPaths.length} of ${mods.length} mods enabled`);
	const need = p.tasks.reduce((s, t) => s + (t.size || 0), 0);
	const st = await storageInfo();
	if (st && st.quota - st.usage < need) log('Warning: probably not enough browser storage for this install', 'error');

	log(`Checking ${p.tasks.length} files`);
	const res = await install(p, ui.progress);
	ui.progress(null);
	log(`Files ready: ${res.downloaded} downloaded, ${res.cached} cached`);

	const gameDir = `${LAYOUT.instances}/${inst.id}`;
	await mkdirs(gameDir);
	if (inst.perfDefaults && !(await readFile(`${gameDir}/options.txt`))) {
		await writeFile(`${gameDir}/options.txt`, new TextEncoder().encode(performanceOptions(runtime)));
		log('First launch: wrote browser-friendly game options (render distance 2, fast graphics, 30 fps cap)');
	}
	const vars = {
		auth_player_name: who.name,
		version_name: inst.version,
		game_directory: gameDir,
		assets_root: LAYOUT.assets,
		game_assets: `${LAYOUT.assets}/virtual/legacy`,
		assets_index_name: version.assetIndex.id,
		auth_uuid: who.uuid,
		auth_access_token: who.token,
		auth_session: who.token,
		auth_xuid: who.xuid,
		clientid: '0',
		user_properties: '{}',
		user_type: who.userType,
		version_type: version.type
	};
	const features = { is_demo_user: who.demo };
	const world = inst.joinWorld?.trim();
	if (world) {
		if (/(^|\s)--quickPlay/.test(inst.gameArgs)) {
			// Two quick-play options make the game crash while parsing arguments.
			log(`Not joining "${world}": the extra game arguments already have a --quickPlay option`, 'error');
		} else if (supportsQuickPlay(version)) {
			features.is_quick_play_singleplayer = true;
			vars.quickPlaySingleplayer = world;
			log(`Joining world "${world}" on launch`);
		} else {
			log(`"Join a world on launch" needs Minecraft 1.20 or newer; ignoring it for ${inst.version}`, 'error');
		}
	}
	const args = gameArguments(version, vars, features);
	if (inst.gameArgs.trim()) args.push(...inst.gameArgs.trim().split(/\s+/));

	// play.js shows the game area here (and for fullscreen, waits for a click
	// and enters fullscreen), so measure the display only afterwards.
	await ui.beforeRun?.(inst);
	// The game window can't be resized later, so its size is fixed here: the
	// whole page, or the instance's fixed size centred in it.
	let w = ui.display.clientWidth;
	let h = ui.display.clientHeight;
	if (inst.window === 'custom') {
		w = inst.width;
		h = inst.height;
		Object.assign(ui.display.style, {
			inset: 'auto',
			left: `${Math.max(0, Math.floor((ui.display.clientWidth - w) / 2))}px`,
			top: `${Math.max(0, Math.floor((ui.display.clientHeight - h) / 2))}px`,
			width: `${w}px`,
			height: `${h}px`
		});
	}
	await cheerpjCreateDisplay(w, h, ui.display);
	args.push('--width', String(w), '--height', String(h));
	log(`Launching ${preArgs[0] ?? mainClass}${preArgs.length ? ' (with browser audio)' : ''}`);
	return cheerpjRunMain(mainClass, classpath.join(':'), ...preArgs, ...args);
}
