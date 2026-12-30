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

const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
const mb = (n) => (n / 1e6).toFixed(1) + ' MB';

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
	const mainClass = version.mainClass;

	await cheerpjInit({ version: runtime.java, wasmGC, enableX11: true, libraries: runtime.libraries, javaProperties, status: 'none' });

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
	const args = gameArguments(version, vars, { is_demo_user: who.demo });
	if (inst.gameArgs.trim()) args.push(...inst.gameArgs.trim().split(/\s+/));

	ui.beforeRun?.();
	// Size the virtual X screen and the game window to the page.
	const w = ui.display.clientWidth;
	const h = ui.display.clientHeight;
	await cheerpjCreateDisplay(w, h, ui.display);
	args.push('--width', String(w), '--height', String(h));
	log(`Launching ${mainClass}`);
	return cheerpjRunMain(mainClass, p.classpath.join(':'), ...args);
}
