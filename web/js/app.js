// Launcher UI: instances, version picker, mods (Modrinth + Fabric), settings,
// accounts. The game itself runs in play.html, opened in its own tab.

import { getManifest, getVersion } from './meta.js';
import { compatibility } from './runtime.js';
import { fabricLoaderVersions } from './loaders.js';
import { KNOWN_BROKEN, applyUpdate, checkUpdates, resolveMod, searchMods } from './modrinth.js';
import { isConfigured, loadAccount, signIn, signOut } from './auth.js';
import {
	createInstance,
	deleteInstance,
	getInstance,
	getSettings,
	listInstances,
	saveSettings,
	updateInstance
} from './store.js';

const $ = (id) => document.getElementById(id);
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
let manifest = null;
let selectedId = null;

// ---- helpers ---------------------------------------------------------------

function el(tag, attrs = {}, ...children) {
	const e = document.createElement(tag);
	for (const [k, v] of Object.entries(attrs)) {
		if (k === 'class') e.className = v;
		else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
		else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
	}
	for (const c of children.flat()) if (c != null) e.append(c);
	return e;
}

let toastTimer;
function toast(msg, error = false) {
	const t = $('toast');
	t.textContent = msg;
	t.className = `toast${error ? ' error' : ''}`;
	t.hidden = false;
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => (t.hidden = true), error ? 7000 : 3500);
}

function iconFor(name) {
	let h = 0;
	for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
	const hues = [140, 30, 200, 270, 0, 50, 175, 320];
	const div = el('div', { class: 'icon' }, (name.trim()[0] ?? '?').toUpperCase());
	div.style.background = `linear-gradient(135deg, hsl(${hues[h % 8]} 45% 42%), hsl(${hues[h % 8]} 45% 28%))`;
	return div;
}

function ago(ts) {
	if (!ts) return 'never';
	const s = (Date.now() - ts) / 1000;
	if (s < 60) return 'just now';
	if (s < 3600) return `${Math.floor(s / 60)} min ago`;
	if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
	return new Date(ts).toLocaleDateString();
}

const versionCache = new Map();
async function versionJSON(id) {
	if (!versionCache.has(id)) versionCache.set(id, getVersion(manifest, id));
	return versionCache.get(id);
}

function showCompat(box, c) {
	box.className = `compat ${c?.level ?? ''}`;
	box.textContent = c?.text ?? '';
}

// ---- instance grid + side panel ---------------------------------------------

function render() {
	const list = listInstances();
	$('empty').hidden = list.length > 0;
	$('grid').replaceChildren(
		...list.map((inst) =>
			el(
				'div',
				{
					class: `card${inst.id === selectedId ? ' selected' : ''}`,
					tabindex: 0,
					onclick: () => select(inst.id),
					ondblclick: () => launch(inst.id),
					onkeydown: (e) => e.key === 'Enter' && launch(inst.id)
				},
				iconFor(inst.name),
				el('div', { class: 'name', title: inst.name }, inst.name),
				el('div', { class: 'ver' }, `${inst.version}${inst.loader === 'fabric' ? ' · Fabric' : ''}`)
			)
		)
	);
	if (selectedId && !getInstance(selectedId)) selectedId = null;
	if (!selectedId && list.length) selectedId = list[0].id;
	renderSide();
}

async function renderSide() {
	const inst = selectedId && getInstance(selectedId);
	$('side').hidden = !inst;
	if (!inst) return;
	$('side-icon').replaceWith(Object.assign(iconFor(inst.name), { id: 'side-icon', className: 'icon big' }));
	$('side-name').textContent = inst.name;
	const enabled = inst.mods.filter((m) => m.enabled).length;
	$('side-meta').textContent = `Minecraft ${inst.version}${inst.loader === 'fabric' ? ` · Fabric · ${enabled} mod${enabled === 1 ? '' : 's'}` : ''}`;
	$('side-played').textContent = `Last played: ${ago(inst.lastPlayed)}`;
	showCompat($('side-compat'), null);
	if (manifest) {
		try {
			const c = compatibility(await versionJSON(inst.version));
			if (selectedId === inst.id) showCompat($('side-compat'), c);
		} catch {}
	}
}

function select(id) {
	selectedId = id;
	render();
}

// ---- launching ---------------------------------------------------------------

function launch(id) {
	const inst = getInstance(id);
	if (!inst) return;
	const url = new URL(`/play.html?instance=${encodeURIComponent(id)}`, location.href).href;
	if (getSettings().openMode === 'tab') {
		if (!window.open(url, '_blank')) toast('The browser blocked the new tab. Allow pop-ups for this site.', true);
		return;
	}
	// about:blank tab with the game page filling it. Must happen synchronously
	// inside the click handler or the pop-up blocker steps in.
	const w = window.open('about:blank', '_blank');
	if (!w) {
		toast('The browser blocked the new tab. Allow pop-ups for this site.', true);
		return;
	}
	const doc = w.document;
	doc.open();
	doc.write('<!doctype html><html><head><meta charset="utf-8"><title></title></head><body></body></html>');
	doc.close();
	doc.title = `${inst.name} · Minecraft ${inst.version}`;
	const style = doc.createElement('style');
	style.textContent = 'html,body{margin:0;height:100%;overflow:hidden;background:#000}iframe{display:block;border:0;width:100%;height:100%}';
	doc.head.append(style);
	const frame = doc.createElement('iframe');
	frame.src = url;
	frame.allow = 'fullscreen; pointer-lock; autoplay; clipboard-read; clipboard-write; gamepad';
	frame.allowFullscreen = true;
	doc.body.append(frame);
	frame.addEventListener('load', () => frame.focus());
	setTimeout(render, 500); // lastPlayed updates
}

// ---- version picker (shared by "add" and "edit") --------------------------------

function versionPicker({ list, filter, snapshots, old, onSelect }) {
	let current = null;
	function draw() {
		if (!manifest) return;
		const q = filter.value.trim().toLowerCase();
		const rows = manifest.versions.filter((v) => {
			if (v.type === 'snapshot' && !snapshots.checked) return false;
			if ((v.type === 'old_alpha' || v.type === 'old_beta') && !old.checked) return false;
			return !q || v.id.toLowerCase().includes(q);
		});
		list.replaceChildren(
			...rows.slice(0, 400).map((v) =>
				el(
					'div',
					{
						class: `v${v.id === current ? ' selected' : ''}`,
						role: 'option',
						'data-id': v.id,
						onclick: () => set(v.id, true)
					},
					el('span', {}, v.id),
					el('span', { class: 'type' }, v.type.replace('old_', '')),
					el('span', { class: 'date' }, v.releaseTime.slice(0, 10))
				)
			)
		);
	}
	function set(id, user) {
		current = id;
		for (const r of list.children) r.classList.toggle('selected', r.dataset.id === id);
		if (user) onSelect(id);
	}
	for (const x of [filter, snapshots, old]) x.addEventListener('input', draw);
	return {
		draw,
		set(id) {
			current = id;
			draw();
			list.querySelector('.selected')?.scrollIntoView({ block: 'center' });
		},
		get value() {
			return current;
		}
	};
}

async function describeVersion(id, compatBox, fabricRadio, fabricNote) {
	showCompat(compatBox, { level: '', text: 'Checking…' });
	fabricNote.textContent = '';
	try {
		const [v, fabric] = await Promise.all([versionJSON(id), fabricLoaderVersions(id).catch(() => [])]);
		showCompat(compatBox, compatibility(v));
		fabricRadio.disabled = fabric.length === 0;
		fabricNote.textContent = fabric.length ? '' : 'Fabric not available for this version';
		if (fabricRadio.disabled && fabricRadio.checked) {
			document.querySelector(`input[name="${fabricRadio.name}"][value="vanilla"]`)?.click();
		}
		return fabric;
	} catch (e) {
		showCompat(compatBox, { level: 'bad', text: e.message });
		return [];
	}
}

// ---- new instance -------------------------------------------------------------

const newPicker = versionPicker({
	list: $('new-versions'),
	filter: $('new-filter'),
	snapshots: $('new-snapshots'),
	old: $('new-old'),
	onSelect: (id) => {
		const name = $('new-name');
		if (!name.dataset.touched) name.value = id;
		describeVersion(id, $('new-compat'), $('new-fabric'), $('new-fabric-note'));
	}
});
$('new-name').addEventListener('input', (e) => (e.target.dataset.touched = '1'));

// Newest version tested end to end (world loads, playable frame rate).
const RECOMMENDED_VERSION = '1.21.11';

function openNew() {
	if (!manifest) return toast('Still loading the version list…');
	$('new-name').value = '';
	delete $('new-name').dataset.touched;
	$('new-snapshots').checked = getSettings().showSnapshots;
	newPicker.set(RECOMMENDED_VERSION);
	$('new-name').value = RECOMMENDED_VERSION;
	describeVersion(RECOMMENDED_VERSION, $('new-compat'), $('new-fabric'), $('new-fabric-note'));
	document.querySelector('input[name="new-loader"][value="vanilla"]').checked = true;
	$('dlg-new').showModal();
}
$('add-instance').addEventListener('click', openNew);
$('empty-add').addEventListener('click', openNew);
$('dlg-new').addEventListener('close', () => {
	if ($('dlg-new').returnValue !== 'create') return;
	const version = newPicker.value;
	if (!version) return toast('Pick a version first', true);
	const loader = document.querySelector('input[name="new-loader"]:checked').value;
	const inst = createInstance({
		name: $('new-name').value.trim() || version,
		version,
		loader,
		sounds: getSettings().sounds
	});
	selectedId = inst.id;
	render();
	toast(`Created "${inst.name}"`);
});

// ---- edit instance (Version / Mods / Settings) -------------------------------------

let editId = null;
const edit = () => getInstance(editId);
const save = (patch) => {
	updateInstance(editId, patch);
	render();
};

const edPicker = versionPicker({
	list: $('ed-versions'),
	filter: $('ed-filter'),
	snapshots: $('ed-snapshots'),
	old: $('ed-old'),
	onSelect: async (id) => {
		const inst = edit();
		if (inst.mods.length && inst.version !== id) toast('Version changed: check your mods for updates on the Mods tab');
		save({ version: id, loaderVersion: null });
		await refreshLoader();
	}
});

async function refreshLoader() {
	const inst = edit();
	const fabric = await describeVersion(inst.version, $('ed-compat'), $('ed-fabric'), $('ed-fabric-note'));
	const sel = $('ed-loader-version');
	sel.hidden = inst.loader !== 'fabric' || !fabric.length;
	sel.replaceChildren(
		el('option', { value: '' }, 'Latest stable'),
		...fabric.map((f) => el('option', { value: f.version }, `${f.version}${f.stable ? '' : ' (beta)'}`))
	);
	sel.value = inst.loaderVersion ?? '';
}

function openEdit(id, tab = 'version') {
	editId = id;
	const inst = edit();
	$('edit-title').textContent = inst.name;
	$('ed-name').value = inst.name;
	$('ed-snapshots').checked = getSettings().showSnapshots || manifest?.versions.find((v) => v.id === inst.version)?.type === 'snapshot';
	edPicker.set(inst.version);
	document.querySelector(`input[name="ed-loader"][value="${inst.loader}"]`).checked = true;
	$('ed-engine').value = inst.engine;
	$('ed-java').value = String(inst.java);
	$('ed-sounds').checked = inst.sounds;
	$('ed-perf').checked = inst.perfDefaults !== false;
	document.querySelector(`input[name="ed-window"][value="${inst.window}"]`).checked = true;
	$('ed-width').value = inst.width;
	$('ed-height').value = inst.height;
	$('ed-size').hidden = inst.window !== 'custom';
	$('ed-fullscreen').checked = inst.fullscreen;
	$('ed-gpu').value = inst.gpu;
	$('ed-join').value = inst.joinWorld;
	$('ed-jvm').value = inst.jvmProps;
	$('ed-args').value = inst.gameArgs;
	refreshLoader();
	showTab(tab);
	$('dlg-edit').showModal();
}

function showTab(tab) {
	for (const b of document.querySelectorAll('#dlg-edit .tabs button')) b.classList.toggle('active', b.dataset.tab === tab);
	for (const s of document.querySelectorAll('#dlg-edit section')) s.hidden = s.dataset.panel !== tab;
	if (tab === 'mods') renderMods();
}

for (const b of document.querySelectorAll('#dlg-edit .tabs button')) b.addEventListener('click', () => showTab(b.dataset.tab));
$('edit-close').addEventListener('click', () => $('dlg-edit').close());
$('ed-name').addEventListener('change', (e) => {
	save({ name: e.target.value.trim() || edit().version });
	$('edit-title').textContent = edit().name;
});
for (const r of document.querySelectorAll('input[name="ed-loader"]'))
	r.addEventListener('change', () => {
		save({ loader: r.value, loaderVersion: null });
		refreshLoader();
	});
$('ed-loader-version').addEventListener('change', (e) => save({ loaderVersion: e.target.value || null }));
$('ed-engine').addEventListener('change', (e) => save({ engine: e.target.value }));
$('ed-java').addEventListener('change', (e) => save({ java: e.target.value === 'auto' ? 'auto' : Number(e.target.value) }));
$('ed-sounds').addEventListener('change', (e) => save({ sounds: e.target.checked }));
$('ed-perf').addEventListener('change', (e) => save({ perfDefaults: e.target.checked }));
for (const r of document.querySelectorAll('input[name="ed-window"]'))
	r.addEventListener('change', () => {
		save({ window: r.value });
		$('ed-size').hidden = r.value !== 'custom';
	});
const clampInt = (v, lo, hi, dflt) => {
	const n = Math.round(Number(v));
	return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};
$('ed-width').addEventListener('change', (e) => {
	const width = clampInt(e.target.value, 320, 7680, 1280);
	e.target.value = width;
	save({ width });
});
$('ed-height').addEventListener('change', (e) => {
	const height = clampInt(e.target.value, 240, 4320, 720);
	e.target.value = height;
	save({ height });
});
$('ed-fullscreen').addEventListener('change', (e) => save({ fullscreen: e.target.checked }));
$('ed-gpu').addEventListener('change', (e) => save({ gpu: e.target.value }));
$('ed-join').addEventListener('change', (e) => save({ joinWorld: e.target.value.trim() }));
$('ed-jvm').addEventListener('change', (e) => save({ jvmProps: e.target.value }));
$('ed-args').addEventListener('change', (e) => save({ gameArgs: e.target.value }));

// ---- mods ------------------------------------------------------------------------

let searchOffset = 0;
let searchTimer;

function modRow(m, actions) {
	return el(
		'div',
		{ class: `mod${m.enabled === false ? ' off' : ''}` },
		m.iconUrl ? el('img', { src: m.iconUrl, alt: '', loading: 'lazy' }) : el('div', { class: 'ph' }),
		el(
			'div',
			{},
			el('div', { class: 't' }, m.title, m.versionNumber ? el('span', { class: 'muted small' }, `  ${m.versionNumber}`) : null),
			el('div', { class: 'd' }, m.dependencyOf ? `Required by ${m.dependencyOf}` : (m.description ?? m.filename ?? '')),
			KNOWN_BROKEN[m.projectId] ? el('div', { class: 'broken' }, `⚠ ${KNOWN_BROKEN[m.projectId]}`) : null
		),
		el('div', { class: 'acts' }, ...actions)
	);
}

function renderMods() {
	const inst = edit();
	const fabric = inst.loader === 'fabric';
	$('mods-disabled').hidden = fabric;
	$('mods-body').hidden = !fabric;
	if (!fabric) return;
	$('mods-count').textContent = inst.mods.length ? `(${inst.mods.filter((m) => m.enabled).length}/${inst.mods.length} enabled)` : '';
	$('mods-installed').replaceChildren(
		...(inst.mods.length
			? inst.mods.map((m) =>
					modRow(m, [
						el('label', { class: 'check', title: 'Enabled' }, el('input', { type: 'checkbox', checked: m.enabled, onchange: (e) => toggleMod(m.projectId, e.target.checked) })),
						el('button', { class: 'danger', onclick: () => removeMod(m.projectId) }, 'Remove')
					])
				)
			: [el('p', { class: 'muted' }, 'No mods yet. Search Modrinth below.')])
	);
	if (!$('mods-results').childElementCount) runSearch(true);
}

function toggleMod(pid, on) {
	save({ mods: edit().mods.map((m) => (m.projectId === pid ? { ...m, enabled: on } : m)) });
	renderMods();
}

function removeMod(pid) {
	const inst = edit();
	const removed = inst.mods.find((m) => m.projectId === pid);
	save({ mods: inst.mods.filter((m) => m.projectId !== pid) });
	renderMods();
	refreshResults();
	if (removed) toast(`Removed ${removed.title}`);
}

async function addMod(hit, btn) {
	const inst = edit();
	if (KNOWN_BROKEN[hit.projectId] && !confirm(`${hit.title} is known not to work in the browser:\n\n${KNOWN_BROKEN[hit.projectId]}\n\nAdd it anyway?`)) return;
	btn.disabled = true;
	btn.textContent = 'Adding…';
	try {
		const entries = await resolveMod(hit.projectId, {
			gameVersion: inst.version,
			loader: 'fabric',
			installed: new Set(inst.mods.map((m) => m.projectId))
		});
		save({ mods: [...edit().mods, ...entries] });
		const deps = entries.length - 1;
		toast(`Added ${hit.title}${deps ? ` and ${deps} required dependenc${deps === 1 ? 'y' : 'ies'}` : ''}`);
		renderMods();
		refreshResults();
	} catch (e) {
		toast(e.message, true);
		btn.disabled = false;
		btn.textContent = 'Add';
	}
}

let lastHits = [];
function refreshResults() {
	const installed = new Set(edit().mods.map((m) => m.projectId));
	$('mods-results').replaceChildren(
		...lastHits.map((h) => {
			const has = installed.has(h.projectId);
			const btn = el('button', { class: has ? '' : 'primary', disabled: has }, has ? 'Installed' : 'Add');
			btn.addEventListener('click', () => addMod(h, btn));
			return modRow({ ...h, description: `${h.description} · by ${h.author} · ${Intl.NumberFormat(undefined, { notation: 'compact' }).format(h.downloads)} downloads` }, [btn]);
		})
	);
}

async function runSearch(reset) {
	const inst = edit();
	if (reset) {
		searchOffset = 0;
		lastHits = [];
	}
	try {
		const res = await searchMods({
			query: $('mods-query').value,
			gameVersion: inst.version,
			loader: 'fabric',
			offset: searchOffset,
			sort: $('mods-sort').value
		});
		lastHits = reset ? res.hits : [...lastHits, ...res.hits];
		searchOffset += res.hits.length;
		$('mods-more').hidden = searchOffset >= res.total;
		refreshResults();
		if (!lastHits.length) $('mods-results').replaceChildren(el('p', { class: 'muted' }, `No Fabric mods found for ${inst.version}.`));
	} catch (e) {
		$('mods-results').replaceChildren(el('p', { class: 'muted' }, `Couldn't reach Modrinth: ${e.message}`));
	}
}

$('mods-query').addEventListener('input', () => {
	clearTimeout(searchTimer);
	searchTimer = setTimeout(() => runSearch(true), 300);
});
$('mods-sort').addEventListener('change', () => runSearch(true));
$('mods-more').addEventListener('click', () => runSearch(false));
$('mods-updates').addEventListener('click', async (e) => {
	const btn = e.target;
	const inst = edit();
	btn.disabled = true;
	btn.textContent = 'Checking…';
	try {
		const ups = await checkUpdates(inst.mods, { gameVersion: inst.version, loader: 'fabric' });
		if (!ups.length) toast('All mods are up to date');
		else if (confirm(`Update ${ups.length} mod${ups.length === 1 ? '' : 's'}?\n\n${ups.map((u) => `${inst.mods.find((m) => m.projectId === u.projectId).title}: ${u.from} → ${u.to}`).join('\n')}`)) {
			const byId = new Map(ups.map((u) => [u.projectId, u.version]));
			save({ mods: edit().mods.map((m) => (byId.has(m.projectId) ? applyUpdate(m, byId.get(m.projectId)) : m)) });
			renderMods();
			toast(`Updated ${ups.length} mod${ups.length === 1 ? '' : 's'}`);
		}
	} catch (err) {
		toast(err.message, true);
	} finally {
		btn.disabled = false;
		btn.textContent = 'Check for updates';
	}
});
$('dlg-edit').addEventListener('close', () => {
	$('mods-results').replaceChildren();
	$('mods-query').value = '';
});

// ---- side panel actions ------------------------------------------------------------

$('side-launch').addEventListener('click', () => launch(selectedId));
for (const b of document.querySelectorAll('.side-actions [data-tab]')) b.addEventListener('click', () => openEdit(selectedId, b.dataset.tab));
$('side-copy').addEventListener('click', () => {
	const { id, created, lastPlayed, ...rest } = getInstance(selectedId);
	const copy = createInstance({ ...rest, name: `${rest.name} (copy)` });
	selectedId = copy.id;
	render();
	toast(`Copied to "${copy.name}"`);
});
$('side-delete').addEventListener('click', () => {
	const inst = getInstance(selectedId);
	if (!confirm(`Delete "${inst.name}"?\n\nIts settings and mod list are removed. Downloaded game files stay cached in this browser for other instances.`)) return;
	deleteInstance(inst.id);
	selectedId = null;
	render();
	toast(`Deleted "${inst.name}"`);
});

// ---- settings ----------------------------------------------------------------------

async function openSettings() {
	const s = getSettings();
	document.querySelector(`input[name="open-mode"][value="${s.openMode}"]`).checked = true;
	$('set-sounds').checked = s.sounds;
	$('set-offline').value = s.offlineName;
	$('set-offline-row').hidden = !LOCAL;
	$('set-storage').textContent = '…';
	$('dlg-settings').showModal();
	try {
		const { usage, quota } = await navigator.storage.estimate();
		$('set-storage').textContent = `${(usage / 1e6).toFixed(0)} MB used of ${(quota / 1e9).toFixed(1)} GB available to this site. Game files are shared between instances.`;
	} catch {
		$('set-storage').textContent = 'Storage estimate unavailable in this browser.';
	}
}
$('open-settings').addEventListener('click', openSettings);
for (const r of document.querySelectorAll('input[name="open-mode"]')) r.addEventListener('change', () => saveSettings({ openMode: r.value }));
$('set-sounds').addEventListener('change', (e) => saveSettings({ sounds: e.target.checked }));
$('set-offline').addEventListener('change', (e) => saveSettings({ offlineName: e.target.value.trim() || 'Player' }));

// ---- accounts -----------------------------------------------------------------------

function renderAccount() {
	const acc = loadAccount();
	$('account-chip').textContent = acc ? (acc.profile?.name ?? 'Signed in') : LOCAL ? `Offline: ${getSettings().offlineName}` : 'Sign in';
	$('acc-status').textContent = acc
		? `Signed in as ${acc.profile?.name ?? '(no Minecraft profile yet)'}${acc.owns ? '' : '. This account doesn\'t own Java Edition, so games start in demo mode.'}`
		: 'Not signed in.';
	$('acc-help').textContent = !isConfigured()
		? 'Microsoft sign-in is not configured: set msaClientId in web/js/config.js (see the README).'
		: acc
			? ''
			: LOCAL
				? 'Without signing in, the game runs in offline dev mode (localhost only).'
				: 'Sign in with the Microsoft account that owns Minecraft.';
	$('acc-signin').hidden = Boolean(acc) || !isConfigured();
	$('acc-signout').hidden = !acc;
}
$('open-accounts').addEventListener('click', () => {
	renderAccount();
	$('dlg-accounts').showModal();
});
$('acc-signin').addEventListener('click', () =>
	signIn()
		.then((acc) => toast(`Signed in as ${acc.profile?.name ?? '(no profile)'}`))
		.catch((e) => toast(e.message, true))
		.finally(renderAccount)
);
$('acc-signout').addEventListener('click', () => {
	signOut();
	renderAccount();
	toast('Signed out');
});

// ---- start ----------------------------------------------------------------------------

render();
renderAccount();
try {
	manifest = await getManifest();
	newPicker.draw();
	renderSide();
} catch (e) {
	toast(`Couldn't load the Minecraft version list: ${e.message}`, true);
}
