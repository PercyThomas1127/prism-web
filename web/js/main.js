import { gameArguments, getManifest, getVersion } from './meta.js';
import { pickRuntime } from './runtime.js';
import { LAYOUT, install, mkdirs, plan, storageInfo } from './install.js';
import { currentAccount, dashedUUID, isConfigured, loadAccount, signIn, signOut } from './auth.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

function log(msg, level = 'info') {
	const line = document.createElement('div');
	line.className = `log-${level}`;
	line.textContent = msg;
	$('log').append(line);
	$('log').scrollTop = $('log').scrollHeight;
	console[level === 'error' ? 'error' : 'log'](`[prism-web] ${msg}`);
	fetch('/log', { method: 'POST', body: `${level}: ${msg}` }).catch(() => {});
}

function mb(n) {
	return (n / 1e6).toFixed(1) + ' MB';
}

// Offline-mode UUID, derived from the name. Dev-only: signed-in launches use
// the Microsoft account's profile UUID.
async function offlineUUID(name) {
	const h = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode('OfflinePlayer:' + name)));
	h[6] = (h[6] & 0x0f) | 0x50;
	h[8] = (h[8] & 0x3f) | 0x80;
	const x = Array.from(h.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
	return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);

/** Who the game runs as: a Microsoft account, demo mode, or (localhost only) offline. */
async function resolveIdentity() {
	let acc = null;
	try {
		acc = await currentAccount();
	} catch (e) {
		log(`Couldn't refresh the Microsoft sign-in: ${e.message}`, 'error');
	}
	if (acc) {
		const demo = !(acc.owns && acc.profile);
		if (demo) log("This account doesn't own Minecraft: Java Edition (or has no profile yet), so the game starts in demo mode");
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
	const name = $('username').value.trim() || 'Player';
	return { name, uuid: await offlineUUID(name), token: '0', xuid: '0', userType: 'legacy', demo: false };
}

function renderAccount() {
	const acc = loadAccount();
	const signedIn = Boolean(acc);
	$('account').textContent = signedIn
		? `Signed in as ${acc.profile?.name ?? '(no Minecraft profile)'}${acc.owns ? '' : ' · demo mode (game not owned)'}`
		: isConfigured()
			? 'Not signed in'
			: 'Microsoft sign-in not configured (set msaClientId in web/js/config.js)';
	$('signin').hidden = signedIn || !isConfigured();
	$('signout').hidden = !signedIn;
	$('username-row').hidden = signedIn || !LOCAL;
}

let manifest;

async function populateVersions() {
	manifest = await getManifest();
	const sel = $('version');
	const showSnapshots = $('snapshots').checked;
	sel.replaceChildren();
	for (const v of manifest.versions) {
		if (v.type !== 'release' && !(showSnapshots && v.type === 'snapshot')) continue;
		sel.append(new Option(v.id, v.id));
	}
	sel.value = params.get('version') ?? '1.8.9';
}

async function launch() {
	for (const el of document.querySelectorAll('#controls input, #controls select, #controls button')) el.disabled = true;
	const id = $('version').value;
	const wasmGC = $('wasmgc').checked;
	const who = await resolveIdentity();

	log(`Fetching version metadata for ${id}`);
	const version = await getVersion(manifest, id);
	const runtime = pickRuntime(version, { wasmGC });
	if (!runtime.ok) throw new Error(`${id} can't run in the browser yet: ${runtime.reason}`);
	if (params.has('java')) runtime.java = Number(params.get('java')); // dev override
	log(`Runtime: CheerpJ Java ${runtime.java}${wasmGC ? ' (WasmGC engine)' : ''}, ${runtime.label}`);

	await cheerpjInit({
		version: runtime.java,
		wasmGC,
		enableX11: true,
		libraries: runtime.libraries,
		javaProperties: [...runtime.javaProperties, ...(params.get('debug') === '1' ? ['org.lwjgl.util.Debug=true'] : [])],
		status: 'none'
	});

	const p = await plan(version, runtime, { sounds: $('sounds').checked });
	if (p.skippedSounds) log(`Skipping ${mb(p.skippedSounds)} of sound assets (tick "Download sounds" to include them)`);
	const need = p.tasks.reduce((s, t) => s + (t.size || 0), 0);
	const st = await storageInfo();
	if (st) {
		log(`Browser storage: ${mb(st.usage)} used of ${mb(st.quota)}${st.persisted ? ' (persistent)' : ''}; this version needs up to ${mb(need)}`);
		if (st.quota - st.usage < need) log('Warning: probably not enough browser storage for this install. Try without sounds.', 'error');
	}
	log(`Installing ${p.tasks.length} files into browser storage`);
	const bar = $('progress');
	bar.hidden = false;
	const res = await install(p, ({ done, total, files, count }) => {
		bar.max = total || 1;
		bar.value = done;
		$('progress-label').textContent = `${files}/${count} files, ${mb(done)} / ${mb(total)}`;
	});
	bar.hidden = true;
	$('progress-label').textContent = '';
	log(`Install done: ${res.downloaded} downloaded, ${res.cached} already cached`);

	const gameDir = `${LAYOUT.instances}/${id}`;
	const vars = {
		auth_player_name: who.name,
		version_name: id,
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
	// The gameDir must exist before Minecraft starts writing to it.
	await mkdirs(gameDir);

	$('controls').hidden = true;
	$('display').hidden = false;
	// Size the virtual X screen to the container and open the game window at the
	// same size; otherwise LWJGL centres an 854x480 window on a 1024x768 screen.
	const w = $('display').clientWidth;
	const h = $('display').clientHeight;
	await cheerpjCreateDisplay(w, h, $('display'));
	args.push('--width', String(w), '--height', String(h));
	log(`Launching ${version.mainClass}`);
	const code = await cheerpjRunMain(version.mainClass, p.classpath.join(':'), ...args);
	log(`Minecraft exited with code ${code}`);
}

$('snapshots').addEventListener('change', populateVersions);
$('signin').addEventListener('click', () =>
	signIn()
		.then((acc) => log(`Signed in as ${acc.profile?.name ?? '(no profile)'}`))
		.catch((e) => log(e.message, 'error'))
		.finally(renderAccount)
);
$('signout').addEventListener('click', () => {
	signOut();
	renderAccount();
});
renderAccount();
$('launch').addEventListener('click', () =>
	launch().catch((e) => {
		log(String(e?.stack ?? e), 'error');
	})
);
for (const [k, el] of [['user', 'username'], ['sounds', 'sounds'], ['wasmgc', 'wasmgc']]) {
	if (!params.has(k)) continue;
	if ($(el).type === 'checkbox') $(el).checked = params.get(k) === '1';
	else $(el).value = params.get(k);
}

await populateVersions();
log('Ready. Mojang version list loaded.');
if (params.get('auto') === '1') $('launch').click();
