package pw.web;

import java.lang.reflect.Method;
import java.nio.FloatBuffer;

/**
 * Plays the game's OpenAL output in the browser.
 *
 * The patched OpenAL library (scripts/patch-openal.py) gives the game a
 * loopback device, which produces audio only when asked to. This thread asks:
 * it renders 1024-frame blocks of 32-bit float stereo with
 * alcRenderSamplesSOFT, packs them as 16-bit PCM and hands them to the page
 * through the {@link WebAudio} natives (web/js/game-audio.js), which schedule
 * them with Web Audio. The page reports how much audio is queued, and this
 * thread sleeps while that is above the target latency (pw.audio.latency,
 * in ms), which keeps rendering in step with playback.
 *
 * (Java Sound is not an option: CheerpJ offers no SourceDataLine for PCM.)
 *
 * LWJGL is called by reflection through the class loader of the game's main
 * thread, so this uses the same LWJGL classes as the game (Fabric loads them
 * in its own class loader), and works with any LWJGL 3 version.
 */
final class AudioPump implements Runnable {
	private static final int FRAMES = 1024;
	private static final int RATE = 48000; // the format the patched alcCreateContext asks for

	private final Thread game;
	private Method getCurrentContext, getContextsDevice, getInteger, render, memAddress, memSet;
	private int ALC_FREQUENCY;

	private AudioPump(Thread game) {
		this.game = game;
	}

	static void start(Thread game) {
		Thread t = new Thread(new AudioPump(game), "Browser audio");
		t.setDaemon(true);
		t.start();
	}

	private static void log(String s) {
		System.out.println("[browser audio] " + s);
	}

	public void run() {
		try {
			// Wait for the game's own startup (it renames its main thread), so its
			// class loader is in place before LWJGL is touched from here. (Not
			// game.isAlive(): CheerpJ reports false for the main thread. This is a
			// daemon thread, so it ends with the game either way.)
			while (true) {
				String n = game.getName();
				if (n.equals("Render thread") || n.equals("Client thread")) break;
				Thread.sleep(250);
			}
			ClassLoader cl = game.getContextClassLoader();
			Class<?> alc10 = Class.forName("org.lwjgl.openal.ALC10", false, cl);
			Class<?> loopback = Class.forName("org.lwjgl.openal.SOFTLoopback", false, cl);
			Class<?> memoryUtil = Class.forName("org.lwjgl.system.MemoryUtil", false, cl);
			Class<?> bufferUtils = Class.forName("org.lwjgl.BufferUtils", false, cl);
			getCurrentContext = alc10.getMethod("alcGetCurrentContext");
			getContextsDevice = alc10.getMethod("alcGetContextsDevice", long.class);
			getInteger = alc10.getMethod("alcGetInteger", long.class, int.class);
			ALC_FREQUENCY = alc10.getField("ALC_FREQUENCY").getInt(null);
			render = loopback.getMethod("nalcRenderSamplesSOFT", long.class, long.class, int.class);
			memAddress = memoryUtil.getMethod("memAddress", FloatBuffer.class);
			memSet = memoryUtil.getMethod("memSet", long.class, int.class, long.class);
			FloatBuffer block = (FloatBuffer) bufferUtils.getMethod("createFloatBuffer", int.class).invoke(null, 2 * FRAMES);
			pump(block);
		} catch (InterruptedException e) {
			// shutting down
		} catch (Throwable t) {
			log("stopped: " + t);
			t.printStackTrace();
		}
	}

	private void pump(FloatBuffer block) throws Exception {
		long addr = (Long) memAddress.invoke(null, block);
		float[] samples = new float[2 * FRAMES];
		// whole chunks, so WebAudio.append always has CHUNK ints to read
		int[] frames = new int[(FRAMES + WebAudio.CHUNK - 1) / WebAudio.CHUNK * WebAudio.CHUNK];
		int latencyMs = Math.max(30, Integer.getInteger("pw.audio.latency", 150));
		WebAudio.queued(RATE);
		log("ready (" + latencyMs + " ms target latency)");
		long device = 0;
		while (true) {
			long ctx = (Long) getCurrentContext.invoke(null);
			long dev = ctx == 0 ? 0 : (Long) getContextsDevice.invoke(null, ctx);
			if (dev == 0) {
				device = 0;
				Thread.sleep(100);
				continue;
			}
			if (dev != device) {
				device = dev;
				int rate = (Integer) getInteger.invoke(null, dev, ALC_FREQUENCY);
				log("playing device " + Long.toHexString(dev) + " at " + rate + " Hz");
				if (rate != RATE) log("unexpected device rate " + rate + " Hz; playback will be off-pitch");
			}
			// Cleared first: if the game destroyed its context a moment ago, the
			// patched alcRenderSamplesSOFT leaves the buffer untouched (silence).
			memSet.invoke(null, addr, 0, 8L * FRAMES);
			render.invoke(null, dev, addr, FRAMES);
			block.clear();
			block.get(samples);
			for (int i = 0; i < FRAMES; i++) {
				frames[i] = (pcm(samples[2 * i]) & 0xffff) | (pcm(samples[2 * i + 1]) << 16);
			}
			for (int o = 0; o < FRAMES; o += WebAudio.CHUNK) {
				WebAudio.append(frames, o, Math.min(WebAudio.CHUNK, FRAMES - o));
			}
			int queued = WebAudio.commit(RATE);
			if (queued > latencyMs) Thread.sleep(queued - latencyMs);
		}
	}

	private static int pcm(float f) {
		return f >= 1f ? 32767 : f <= -1f ? -32768 : Math.round(f * 32767f);
	}
}
