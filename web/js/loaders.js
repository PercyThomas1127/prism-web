// Mod loaders. Currently Fabric, via meta.fabricmc.net (CORS-enabled).
// A loader profile is merged on top of the vanilla version JSON, like Prism's
// component system does with net.fabricmc.fabric-loader + intermediary.

import { mavenPath, parseName } from './meta.js';

const FABRIC_META = 'https://meta.fabricmc.net/v2';

// Fabric meta answers unsupported versions with a 404 that has no CORS
// header (a console error in the browser), so check the supported list first.
let gameVersions = null;
function fabricGameVersions() {
	gameVersions ??= fetch(`${FABRIC_META}/versions/game`)
		.then((r) => (r.ok ? r.json() : []))
		.then((list) => new Set(list.map((v) => v.version)))
		.catch(() => {
			gameVersions = null;
			return new Set();
		});
	return gameVersions;
}

/** Fabric loader versions available for a game version (newest first). */
export async function fabricLoaderVersions(gameVersion) {
	if (!(await fabricGameVersions()).has(gameVersion)) return [];
	const r = await fetch(`${FABRIC_META}/versions/loader/${encodeURIComponent(gameVersion)}`);
	if (!r.ok) return [];
	const list = await r.json();
	return list.map((e) => ({ version: e.loader.version, stable: e.loader.stable }));
}

export async function fabricSupports(gameVersion) {
	return (await fabricLoaderVersions(gameVersion)).length > 0;
}

/**
 * Returns the vanilla version JSON with the Fabric profile applied:
 * Fabric's libraries first (they win on group:artifact clashes), Knot as the
 * main class, and Fabric's JVM system properties.
 */
export async function applyFabric(vanilla, loaderVersion) {
	let lv = loaderVersion;
	if (!lv) {
		const versions = await fabricLoaderVersions(vanilla.id);
		if (!versions.length) throw new Error(`Fabric doesn't support Minecraft ${vanilla.id}`);
		lv = (versions.find((v) => v.stable) ?? versions[0]).version;
	}
	const r = await fetch(`${FABRIC_META}/versions/loader/${encodeURIComponent(vanilla.id)}/${encodeURIComponent(lv)}/profile/json`);
	if (!r.ok) throw new Error(`Couldn't get the Fabric ${lv} profile for ${vanilla.id} (HTTP ${r.status})`);
	const profile = await r.json();

	const fabricLibs = profile.libraries.map((l) => {
		const path = mavenPath(parseName(l.name));
		const base = (l.url ?? 'https://maven.fabricmc.net/').replace(/\/?$/, '/');
		return { name: l.name, downloads: { artifact: { path, url: base + path, sha1: l.sha1, size: l.size } } };
	});
	const key = (lib) => {
		const n = parseName(lib.name);
		return `${n.g}:${n.a}${n.c ? ':' + n.c : ''}`;
	};
	const taken = new Set(fabricLibs.map(key));

	const jvmProps = (profile.arguments?.jvm ?? [])
		.filter((a) => typeof a === 'string' && a.startsWith('-D'))
		.map((a) => a.slice(2));

	return {
		...vanilla,
		id: vanilla.id, // keep the vanilla id: assets, gameDir names and version_name use it
		mainClass: profile.mainClass,
		libraries: [...fabricLibs, ...vanilla.libraries.filter((l) => !taken.has(key(l)))],
		loader: { type: 'fabric', version: lv, jvmProps }
	};
}
