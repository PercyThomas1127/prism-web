// Mojang version metadata: manifest, version JSON, rules, library names.
// Mirrors what Prism's launcher/minecraft/* does on desktop.

export const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';

// Hosts without CORS headers go through the dev server's pass-through relay.
// piston-meta, piston-data, launchermeta and launcher.mojang.com send
// `access-control-allow-origin: *`, so the browser fetches those directly.
const RELAY = {
	'https://libraries.minecraft.net/': '/relay/libraries/',
	'https://resources.download.minecraft.net/': '/relay/resources/',
	'https://repo1.maven.org/maven2/': '/relay/maven/'
};

export function viaRelay(url) {
	for (const [prefix, local] of Object.entries(RELAY)) {
		if (url.startsWith(prefix)) return local + url.slice(prefix.length);
	}
	return url;
}

export async function getJSON(url) {
	const r = await fetch(viaRelay(url));
	if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
	return r.json();
}

export async function getManifest() {
	return getJSON(MANIFEST_URL);
}

export async function getVersion(manifest, id) {
	const entry = manifest.versions.find((v) => v.id === id);
	if (!entry) throw new Error(`Unknown version ${id}`);
	return getJSON(entry.url);
}

// We present as Linux (CheerpJ emulates a Linux system). No architecture is
// claimed, so arch-specific rules (natives for x86/arm64) never match: we
// supply WebAssembly natives ourselves.
const OS_NAME = 'linux';

export function rulesAllow(rules, features = {}) {
	if (!rules || rules.length === 0) return true;
	let allowed = false;
	for (const rule of rules) {
		let match = true;
		if (rule.os) {
			if (rule.os.name && rule.os.name !== OS_NAME) match = false;
			if (rule.os.arch) match = false;
		}
		if (rule.features) {
			for (const [k, v] of Object.entries(rule.features)) {
				if (!!features[k] !== v) match = false;
			}
		}
		if (match) allowed = rule.action === 'allow';
	}
	return allowed;
}

export function parseName(name) {
	const [g, a, v, c] = name.split(':');
	return { g, a, v, c };
}

export function mavenPath({ g, a, v, c }) {
	return `${g.replace(/\./g, '/')}/${a}/${v}/${a}-${v}${c ? '-' + c : ''}.jar`;
}

// Expand ${placeholders} in an argument string.
export function substitute(str, vars) {
	return str.replace(/\$\{([a-zA-Z_]+)\}/g, (m, k) => (k in vars ? vars[k] : m));
}

// Game arguments for both the legacy (`minecraftArguments`) and the 1.13+
// (`arguments.game`) formats. Rule-guarded args are included only for the
// feature flags passed in (we use is_demo_user; custom resolution is added by
// the caller, quick play is unused).
export function gameArguments(version, vars, features = {}) {
	if (version.minecraftArguments) {
		const args = version.minecraftArguments.split(/\s+/).map((a) => substitute(a, vars));
		if (features.is_demo_user) args.push('--demo');
		return args;
	}
	const out = [];
	for (const arg of version.arguments?.game ?? []) {
		if (typeof arg === 'string') out.push(substitute(arg, vars));
		else if (rulesAllow(arg.rules, features)) {
			const vals = Array.isArray(arg.value) ? arg.value : [arg.value];
			out.push(...vals.map((a) => substitute(a, vars)));
		}
	}
	return out;
}
