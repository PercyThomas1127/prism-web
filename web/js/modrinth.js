// Modrinth API (api.modrinth.com and cdn.modrinth.com both allow CORS).
// Browsers can't set a custom User-Agent, which Modrinth asks API clients for;
// the Referer/Origin still identifies us.

const API = 'https://api.modrinth.com/v2';

async function get(path) {
	const r = await fetch(API + path);
	if (!r.ok) throw new Error(`Modrinth: HTTP ${r.status} for ${path}`);
	return r.json();
}

// Mods tested and known not to work on CheerpJ, by Modrinth project ID.
export const KNOWN_BROKEN = {
	AANobbMI: "Crashes on entering a world: Sodium needs glBindFragDataLocation, which CheerpJ's OpenGL layer (and WebGL) lacks",
	YL57xq9U: 'Needs Sodium, which crashes on entering a world in the browser'
};

const q = (v) => encodeURIComponent(JSON.stringify(v));

/** Search mods compatible with a game version + loader. */
export async function searchMods({ query = '', gameVersion, loader, offset = 0, limit = 20, sort = 'relevance' }) {
	const facets = [['project_type:mod'], [`categories:${loader}`], [`versions:${gameVersion}`]];
	const res = await get(`/search?query=${encodeURIComponent(query)}&facets=${q(facets)}&index=${sort}&offset=${offset}&limit=${limit}`);
	return {
		total: res.total_hits,
		hits: res.hits.map((h) => ({
			projectId: h.project_id,
			slug: h.slug,
			title: h.title,
			description: h.description,
			author: h.author,
			downloads: h.downloads,
			iconUrl: h.icon_url
		}))
	};
}

/** Best version of a project for this game version + loader (prefers releases). */
async function bestVersion(projectId, gameVersion, loader) {
	const versions = await get(`/project/${projectId}/version?game_versions=${q([gameVersion])}&loaders=${q([loader])}`);
	return versions.find((v) => v.version_type === 'release') ?? versions[0] ?? null;
}

function modEntry(project, version, dependencyOf = null) {
	const file = version.files.find((f) => f.primary) ?? version.files[0];
	return {
		projectId: project.id,
		versionId: version.id,
		title: project.title,
		iconUrl: project.icon_url ?? null,
		versionNumber: version.version_number,
		filename: file.filename,
		url: file.url,
		sha1: file.hashes.sha1,
		size: file.size,
		enabled: true,
		dependencyOf
	};
}

/**
 * Resolves a project and its required dependencies into mod entries.
 * `installed` (projectIds) are skipped. Throws if the project has no
 * compatible version.
 */
export async function resolveMod(projectId, { gameVersion, loader, installed = new Set() }) {
	const out = [];
	const seen = new Set(installed);
	async function visit(pid, parent) {
		if (seen.has(pid)) return;
		seen.add(pid);
		const [project, version] = await Promise.all([get(`/project/${pid}`), bestVersion(pid, gameVersion, loader)]);
		if (!version) {
			if (parent) throw new Error(`Required dependency "${project.title}" has no ${loader} build for ${gameVersion}`);
			throw new Error(`"${project.title}" has no ${loader} build for ${gameVersion}`);
		}
		out.push(modEntry(project, version, parent));
		for (const dep of version.dependencies ?? []) {
			if (dep.dependency_type !== 'required') continue;
			let depPid = dep.project_id;
			if (!depPid && dep.version_id) depPid = (await get(`/version/${dep.version_id}`)).project_id;
			if (depPid) await visit(depPid, project.title);
		}
	}
	await visit(projectId, null);
	return out;
}

/** Checks installed mods for newer compatible versions. */
export async function checkUpdates(mods, { gameVersion, loader }) {
	const updates = [];
	for (const m of mods) {
		const v = await bestVersion(m.projectId, gameVersion, loader);
		if (v && v.id !== m.versionId) updates.push({ projectId: m.projectId, from: m.versionNumber, to: v.version_number, version: v });
	}
	return updates;
}

export function applyUpdate(mod, version) {
	const file = version.files.find((f) => f.primary) ?? version.files[0];
	return { ...mod, versionId: version.id, versionNumber: version.version_number, filename: file.filename, url: file.url, sha1: file.hashes.sha1, size: file.size };
}
