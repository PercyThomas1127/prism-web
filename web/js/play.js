import { getInstance, updateInstance } from './store.js';
import { launchInstance } from './launch.js';

const $ = (id) => document.getElementById(id);
const mb = (n) => (n / 1e6).toFixed(1) + ' MB';

function log(msg, level = 'info') {
	const line = document.createElement('div');
	line.className = `log-${level}`;
	line.textContent = msg;
	$('log').append(line);
	$('log').scrollTop = $('log').scrollHeight;
	console[level === 'error' ? 'error' : 'log'](`[prism-web] ${msg}`);
	fetch('/log', { method: 'POST', body: `${level}: ${msg}` }).catch(() => {});
}

function progress(p) {
	const bar = $('progress');
	if (!p) {
		bar.hidden = true;
		$('progress-label').textContent = '';
		return;
	}
	bar.hidden = false;
	bar.max = p.total || 1;
	bar.value = p.done;
	$('progress-label').textContent = `${p.files}/${p.count} files · ${mb(p.done)} / ${mb(p.total)}`;
}

const id = new URLSearchParams(location.search).get('instance');
const inst = id && getInstance(id);

// If we're inside the about:blank wrapper, keep its tab title in sync.
function setTitle(t) {
	document.title = t;
	try {
		if (window.parent !== window) window.parent.document.title = t;
	} catch {}
}

if (!inst) {
	$('title').textContent = 'Instance not found';
	log('This instance no longer exists. Close this tab and pick one in the launcher.', 'error');
} else {
	setTitle(`${inst.name} · Minecraft ${inst.version}`);
	$('title').textContent = inst.name;
	$('subtitle').textContent = `Minecraft ${inst.version}${inst.loader === 'fabric' ? ' · Fabric' : ''}`;
	updateInstance(inst.id, { lastPlayed: Date.now() });

	launchInstance(inst, {
		log,
		progress,
		display: $('display'),
		async beforeRun(inst) {
			if (inst.fullscreen && !document.fullscreenElement) {
				// Browsers allow fullscreen only from a click in this tab.
				$('title').textContent = 'Ready';
				const btn = $('start');
				btn.hidden = false;
				btn.focus();
				await new Promise((resolve) => btn.addEventListener('click', resolve, { once: true }));
				btn.hidden = true;
				try {
					await document.documentElement.requestFullscreen();
					// Chromium: let Esc reach the game (holding Esc still exits fullscreen).
					navigator.keyboard?.lock?.(['Escape']).catch(() => {});
					// Let the layout settle at the new size before the game window is sized.
					await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
				} catch (e) {
					log(`Fullscreen was refused (${e?.message ?? e}); starting in the tab`, 'error');
				}
			}
			$('loading').hidden = true;
			$('display').hidden = false;
		}
	})
		.then((code) => {
			$('display').hidden = true;
			$('loading').hidden = false;
			$('title').textContent = code === 0 ? 'Game closed' : 'The game stopped';
			log(`Minecraft exited with code ${code}. You can close this tab.`, code === 0 ? 'info' : 'error');
		})
		.catch((e) => {
			$('display').hidden = true;
			$('loading').hidden = false;
			$('title').textContent = "Couldn't start the game";
			log(String(e?.message ?? e), 'error');
		});
}
