// Instance and settings storage (localStorage). Game files themselves live in
// CheerpJ's /files/ (IndexedDB); this only holds small metadata.

const INSTANCES = 'prism-web.instances';
const SETTINGS = 'prism-web.settings';

function read(key, fallback) {
	try {
		return JSON.parse(localStorage.getItem(key)) ?? fallback;
	} catch {
		return fallback;
	}
}

function write(key, value) {
	try {
		localStorage.setItem(key, JSON.stringify(value));
		return true;
	} catch {
		return false;
	}
}

// ---- settings --------------------------------------------------------------

export const DEFAULT_SETTINGS = {
	openMode: 'blank', // 'blank' = about:blank tab, 'tab' = normal new tab
	sounds: false, // default for new instances
	showSnapshots: false,
	offlineName: 'Player' // offline dev mode (localhost only)
};

export function getSettings() {
	return { ...DEFAULT_SETTINGS, ...read(SETTINGS, {}) };
}

export function saveSettings(patch) {
	const next = { ...getSettings(), ...patch };
	write(SETTINGS, next);
	return next;
}

// ---- instances -------------------------------------------------------------

export const DEFAULT_INSTANCE = {
	name: 'New instance',
	version: '1.21.11',
	loader: 'vanilla', // 'vanilla' | 'fabric'
	loaderVersion: null, // Fabric loader version, null = latest stable
	engine: 'auto', // 'auto' | 'default' | 'wasmgc'
	java: 'auto', // 'auto' | 8 | 11 | 17 | 21 | 25
	sounds: false,
	perfDefaults: true, // write options.txt tuned for the browser on first launch
	gpu: 'default', // WebGL powerPreference: 'default' | 'high-performance' | 'low-power'
	window: 'fill', // game window: 'fill' = the whole tab, 'custom' = width x height
	width: 1280,
	height: 720,
	fullscreen: false, // ask for fullscreen with a click before the game window opens
	joinWorld: '', // Quick Play: open this singleplayer world (folder name) on launch, 1.20+
	jvmProps: '', // extra -D properties, one per line (key=value)
	gameArgs: '', // extra game arguments, space separated
	mods: [], // see modrinth.js modEntry()
	created: 0,
	lastPlayed: 0
};

export function listInstances() {
	return read(INSTANCES, []).sort((a, b) => (b.lastPlayed || b.created) - (a.lastPlayed || a.created));
}

export function getInstance(id) {
	const inst = read(INSTANCES, []).find((i) => i.id === id);
	return inst ? { ...DEFAULT_INSTANCE, ...inst } : null;
}

export function createInstance(fields) {
	const all = read(INSTANCES, []);
	const inst = { ...DEFAULT_INSTANCE, ...fields, id: crypto.randomUUID().slice(0, 8), created: Date.now() };
	all.push(inst);
	write(INSTANCES, all);
	return inst;
}

export function updateInstance(id, patch) {
	const all = read(INSTANCES, []);
	const i = all.findIndex((x) => x.id === id);
	if (i < 0) return null;
	all[i] = { ...all[i], ...patch };
	write(INSTANCES, all);
	return { ...DEFAULT_INSTANCE, ...all[i] };
}

export function deleteInstance(id) {
	write(
		INSTANCES,
		read(INSTANCES, []).filter((i) => i.id !== id)
	);
}

/** Parses the instance's "key=value" lines into CheerpJ javaProperties. */
export function parseJvmProps(text) {
	return text
		.split('\n')
		.map((l) => l.trim().replace(/^-D/, ''))
		.filter((l) => l && !l.startsWith('#') && l.includes('='));
}
