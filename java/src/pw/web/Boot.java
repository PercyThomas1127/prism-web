package pw.web;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.util.Arrays;

/**
 * Entry point used instead of the game's main class when browser audio is on:
 * starts {@link AudioPump}, then runs the real main class (first argument)
 * with the remaining arguments, on this same thread.
 */
public final class Boot {
	private Boot() {}

	public static void main(String[] args) throws Throwable {
		if (args.length == 0) throw new IllegalArgumentException("usage: pw.web.Boot <main class> [args...]");
		if (Boolean.getBoolean("pw.audio")) AudioPump.start(Thread.currentThread());
		Method main = Class.forName(args[0]).getMethod("main", String[].class);
		try {
			main.invoke(null, (Object) Arrays.copyOfRange(args, 1, args.length));
		} catch (InvocationTargetException e) {
			throw e.getCause();
		}
	}
}
