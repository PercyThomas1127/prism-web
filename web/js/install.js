// Downloads a version's client jar, libraries and assets from Mojang straight into
// the browser's CheerpJ filesystem (/files/ = IndexedDB). Nothing derived from
// Mojang's files is stored anywhere but this browser.

import { getJSON, mavenPath, parseName, rulesAllow, viaRelay } from './meta.js';

// ---- CheerpJ virtual filesystem helpers ------------------------------------

// cheerpOSCreateDir is undocumented but stable across engines. We use it rather
// than java.io.File via library mode, because library mode is broken under the
// experimental WasmGC engine (constructors throw, later calls hang).
// It creates one level only, so walk the path.
const madeDirs = new Map(); // dir -> Promise

function createDir(dir) {
	return new Promise((resolve) => cheerpOSCreateDir(dir, {}, 0o755, resolve));
}

export function mkdirs(dir) {
	if (!dir || dir === '/files') return Promise.resolve();
	if (!madeDirs.has(dir)) {
		const parent = dir.slice(0, dir.lastIndexOf('/'));
		madeDirs.set(dir, mkdirs(parent).then(() => createDir(dir)));
	}
	return madeDirs.get(dir);
}

export async function writeFile(path, bytes) {
	await mkdirs(path.slice(0, path.lastIndexOf('/')));
	await new Promise((resolve, reject) => {
		const fds = [];
		cheerpOSOpen(fds, path, 'w', (fd) => {
			if (fd < 0) return reject(new Error(`cannot open ${path} for writing`));
			cheerpOSWrite(fds, fd, bytes, 0, bytes.length, (n) =>
				cheerpOSClose(fds, fd, () =>
					n === bytes.length ? resolve() : reject(new Error(`short write to ${path} (${n}/${bytes.length}); browser storage may be full`))
				)
			);
		});
	});
}

export async function readFile(path) {
	const blob = await cjFileBlob(path);
	return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}

async function sha1(bytes) {
	const h = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes));
	return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
}

// ---- Install plan ----------------------------------------------------------

export const LAYOUT = {
	libraries: '/files/libraries',
	assets: '/files/assets',
	versions: '/files/versions',
	instances: '/files/instances',
	mods: '/files/mods-cache'
};

/**
 * Builds the list of files to fetch and the classpath, like Prism's
 * LaunchProfile + library resolution.
 */
export async function plan(version, runtime, { sounds, mods = [] }) {
	const tasks = [];
	const classpath = [...runtime.extraJars];

	for (const lib of version.libraries) {
		if (!rulesAllow(lib.rules)) continue;
		const name = parseName(lib.name);
		if (name.c?.startsWith('natives')) continue; // 1.19+ native jars
		if (runtime.dropLibrary(name)) continue;
		const art = lib.downloads?.artifact;
		if (!art) continue; // legacy native-only entries (lwjgl-platform etc.)
		const path = `${LAYOUT.libraries}/${art.path ?? mavenPath(name)}`;
		tasks.push({ url: art.url, path, sha1: art.sha1, size: art.size });
		classpath.push(path);
	}

	// Our own wasm natives that must exist as real files (no checksum: they are
	// ours and may change between builds, so always refresh them).
	for (const n of runtime.nativeFiles) tasks.push({ url: n.url, path: n.path, sha1: null, size: 0 });

	const client = version.downloads.client;
	const clientPath = `${LAYOUT.versions}/${version.id}/${version.id}.jar`;
	tasks.push({ url: client.url, path: clientPath, sha1: client.sha1, size: client.size });
	classpath.push(clientPath);

	const index = await getJSON(version.assetIndex.url);
	const indexBytes = new TextEncoder().encode(JSON.stringify(index));
	let skippedSounds = 0;
	for (const [name, obj] of Object.entries(index.objects)) {
		if (!sounds && name.endsWith('.ogg')) {
			skippedSounds += obj.size;
			continue;
		}
		const sub = `${obj.hash.slice(0, 2)}/${obj.hash}`;
		tasks.push({
			url: `https://resources.download.minecraft.net/${sub}`,
			path: `${LAYOUT.assets}/objects/${sub}`,
			sha1: obj.hash,
			size: obj.size
		});
	}

	// Mods: cached by SHA-1 so versions never collide and switching mods on or
	// off needs no deletes; Fabric is pointed at them with fabric.addMods.
	const modPaths = [];
	for (const m of mods) {
		if (!m.enabled) continue;
		const path = `${LAYOUT.mods}/${m.sha1}/${m.filename}`;
		tasks.push({ url: m.url, path, sha1: m.sha1, size: m.size });
		modPaths.push(path);
	}

	return {
		tasks,
		classpath,
		modPaths,
		assetIndex: { path: `${LAYOUT.assets}/indexes/${version.assetIndex.id}.json`, bytes: indexBytes },
		skippedSounds
	};
}

// ---- Execution -------------------------------------------------------------

const STATE_PATH = '/files/prism-web-installed.json';

/** Asks the browser not to evict our storage, and reports the quota. */
export async function storageInfo() {
	if (!navigator.storage?.estimate) return null;
	const persisted = await navigator.storage.persist?.().catch(() => false);
	const { usage, quota } = await navigator.storage.estimate();
	return { usage, quota, persisted };
}

// A request that makes no progress for this long is abandoned and retried.
const STALL_MS = 30000;
const RETRIES = 4;

async function fetchBytes(url) {
	const ctl = new AbortController();
	let timer = setTimeout(() => ctl.abort(), STALL_MS);
	try {
		const r = await fetch(viaRelay(url), { signal: ctl.signal });
		if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status} for ${url}`), { fatal: r.status === 404 });
		// Read in chunks so a stalled body is caught too, not just a slow start.
		const reader = r.body.getReader();
		const chunks = [];
		let n = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			chunks.push(value);
			n += value.length;
			clearTimeout(timer);
			timer = setTimeout(() => ctl.abort(), STALL_MS);
		}
		const out = new Uint8Array(n);
		let o = 0;
		for (const c of chunks) out.set(c, (o += c.length) - c.length);
		return out;
	} catch (e) {
		if (e.name === 'AbortError') throw new Error(`download stalled: ${url}`);
		throw e;
	} finally {
		clearTimeout(timer);
	}
}

async function fetchVerified(t) {
	for (let attempt = 1; ; attempt++) {
		try {
			const bytes = await fetchBytes(t.url);
			if (t.sha1 && (await sha1(bytes)) !== t.sha1) throw new Error(`SHA-1 mismatch for ${t.url}`);
			return bytes;
		} catch (e) {
			if (e.fatal || attempt > RETRIES) throw e;
			await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
		}
	}
}

/**
 * Runs the plan with a small download pool. Files already verified are
 * skipped; progress is saved as it goes, so an interrupted install resumes.
 */
export async function install(p, onProgress) {
	const state = JSON.parse(new TextDecoder().decode((await readFile(STATE_PATH)) ?? new TextEncoder().encode('{}')));
	// The asset index can list the same object under several names.
	const unique = [...new Map(p.tasks.map((t) => [t.path, t])).values()];
	const todo = unique.filter((t) => !t.sha1 || state[t.path] !== t.sha1);
	const total = todo.reduce((s, t) => s + (t.size || 0), 0);
	let done = 0;
	let files = 0;
	let failed = null;
	let lastSave = Date.now();
	const saveState = () => writeFile(STATE_PATH, new TextEncoder().encode(JSON.stringify(state)));

	await writeFile(p.assetIndex.path, p.assetIndex.bytes);

	const queue = [...todo];
	async function worker() {
		while (queue.length && !failed) {
			const t = queue.shift();
			try {
				const bytes = await fetchVerified(t);
				await writeFile(t.path, bytes);
				state[t.path] = t.sha1;
				done += t.size || bytes.length;
				files++;
				onProgress({ done, total, files, count: todo.length, current: t.path });
				if (Date.now() - lastSave > 5000) {
					lastSave = Date.now();
					await saveState();
				}
			} catch (e) {
				failed ??= e;
			}
		}
	}
	await Promise.all(Array.from({ length: 8 }, worker));
	await saveState();
	if (failed) throw failed;
	return { downloaded: todo.length, cached: unique.length - todo.length };
}
