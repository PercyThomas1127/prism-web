// Loaded before CheerpJ on the game page. CheerpJ turns the game's Java HTTP
// requests into browser fetch() calls, and two Mojang APIs the game talks to
// send no CORS headers, so the browser blocks them: profile lookups (skins)
// and chat-signing keys / player attributes. Send those through the dev
// server's pass-through relay instead. Everything else is untouched.
(() => {
	const MAP = {
		'https://api.minecraftservices.com/': '/relay/mcapi/',
		'https://sessionserver.mojang.com/': '/relay/session/'
	};
	const rewrite = (url) => {
		for (const [from, to] of Object.entries(MAP)) if (url.startsWith(from)) return to + url.slice(from.length);
		return null;
	};
	const realFetch = window.fetch.bind(window);
	window.fetch = (input, init) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
		const to = url && rewrite(url);
		if (!to) return realFetch(input, init);
		return input instanceof Request ? realFetch(new Request(to, input), init) : realFetch(to, init);
	};
	const open = XMLHttpRequest.prototype.open;
	XMLHttpRequest.prototype.open = function (method, url, ...rest) {
		return open.call(this, method, rewrite(String(url)) ?? url, ...rest);
	};
})();
