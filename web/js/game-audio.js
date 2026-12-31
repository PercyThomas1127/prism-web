// Web Audio output for the game: the JavaScript half of pw.web.AudioPump
// (java/src/pw/web/AudioPump.java). The pump renders the game's OpenAL
// loopback device in 1024-frame blocks and hands each one over through the
// pw.web.WebAudio natives: append() stages frames, commit() schedules the
// staged frames to start right after the previous block.
//
// The natives take only ints, because CheerpJ's WasmGC engine passes arrays
// and strings to JavaScript natives as undefined. Each int is one stereo
// frame: two 16-bit signed samples, left in the low half.
//
// commit() returns how many milliseconds are queued, minus a cushion that
// grows after an underrun: the game shares one thread with everything else,
// and a long frame can starve the pump, so a gap makes the queue a little
// deeper.

const START_AHEAD = 0.1; // seconds of lead when (re)starting playback (covers rendering the next block)
const CUSHION_STEP = 40; // ms added to the queue after each underrun
const CUSHION_MAX = 300;

export function createGameAudio() {
	let ctx = null;
	let next = 0; // AudioContext time where the next block starts
	let cushion = 0;
	let wallEnd = 0; // while audio is blocked: performance.now() when the discarded audio would have ended
	const stats = { blocks: 0, played: 0, underruns: 0, peak: 0 };

	function context(rate) {
		if (ctx) return ctx;
		ctx = new AudioContext({ sampleRate: rate, latencyHint: 'interactive' });
		// Browsers start audio suspended until the page gets a click or key press.
		const resume = () => {
			if (ctx.state !== 'running') ctx.resume().catch(() => {});
		};
		addEventListener('pointerdown', resume, true);
		addEventListener('keydown', resume, true);
		return ctx;
	}

	const STAGE_MAX = 8192;
	const stageL = new Float32Array(STAGE_MAX);
	const stageR = new Float32Array(STAGE_MAX);
	let staged = 0;

	function queuedMs(ac) {
		if (ac.state !== 'running') return Math.max(0, Math.round(wallEnd - performance.now()));
		return Math.max(0, Math.round((next - ac.currentTime) * 1000 - cushion));
	}

	function append(a) {
		const n = Math.min(a[0] | 0, a.length - 1, STAGE_MAX - staged);
		for (let i = 1; i <= n; i++) {
			const v = a[i] | 0;
			const l = (v << 16) >> 16; // low half, sign-extended
			const r = v >> 16;
			stageL[staged] = l / 32768;
			stageR[staged] = r / 32768;
			staged++;
			stats.peak = Math.max(stats.peak, Math.abs(l), Math.abs(r));
		}
		return staged;
	}

	function commit(rate) {
		const ac = context(rate);
		const frames = staged;
		staged = 0;
		if (!frames) return queuedMs(ac);
		stats.blocks++;
		if (ac.state !== 'running') {
			// Discard in real time, so the game's sounds keep their timing and
			// nothing piles up for when audio is allowed.
			wallEnd = Math.max(wallEnd, performance.now()) + (frames * 1000) / rate;
			next = 0;
			return queuedMs(ac);
		}
		const now = ac.currentTime;
		if (next < now) {
			if (next > 0) {
				cushion = Math.min(CUSHION_MAX, cushion + CUSHION_STEP);
				stats.underruns++;
			}
			next = now + START_AHEAD;
		}
		const buf = ac.createBuffer(2, frames, rate);
		buf.copyToChannel(stageL.subarray(0, frames), 0);
		buf.copyToChannel(stageR.subarray(0, frames), 1);
		const src = ac.createBufferSource();
		src.buffer = buf;
		src.connect(ac.destination);
		src.start(next);
		stats.played++;
		next += frames / rate;
		return queuedMs(ac);
	}

	// The natives are plain functions, not async ones: on the WasmGC engine an
	// async native's return value reaches Java as 0.
	// The classic engine passes the library object first; the WasmGC engine
	// passes only the Java arguments (and sometimes a trailing null).
	const javaArgs = (a) => (a.length && a[0] !== null && typeof a[0] === 'object' ? Array.prototype.slice.call(a, 1) : a);

	return {
		natives: {
			Java_pw_web_WebAudio_queued(...a) {
				return queuedMs(context(javaArgs(a)[0] | 0 || 48000));
			},
			Java_pw_web_WebAudio_append(...a) {
				return append(javaArgs(a));
			},
			Java_pw_web_WebAudio_commit(...a) {
				return commit(javaArgs(a)[0] | 0 || 48000);
			}
		},
		/** For diagnostics: context state, queue depth, and what has been pushed. */
		state: () => ({ state: ctx?.state ?? 'none', queuedMs: ctx ? queuedMs(ctx) : 0, cushion, staged, ...stats })
	};
}
