// First-launch game options tuned for the browser. Everything runs on one
// browser thread, so render distance, clouds, particles and frame rate cost
// far more than on desktop. Written only when the instance has no
// options.txt yet; players can change anything in the game afterwards.

const COMMON = {
	renderDistance: 2,
	particles: 2, // minimal
	mipmapLevels: 0,
	entityShadows: false,
	maxFps: 30,
	enableVsync: false,
	fullscreen: false,
	tutorialStep: 'none'
};

// LWJGL 2 era (≤1.12.2) uses the older key names and integer values.
const LEGACY = { ...COMMON, fancyGraphics: false, ao: 0, renderClouds: false, useVbo: true, fboEnable: true };

const MODERN = {
	...COMMON,
	simulationDistance: 5, // the minimum
	graphicsMode: 0, // fast
	ao: false,
	renderClouds: '"false"',
	biomeBlendRadius: 0,
	entityDistanceScaling: 0.5,
	prioritizeChunkUpdates: 0,
	// Skip first-run screens.
	onboardAccessibility: false,
	skipMultiplayerWarning: true,
	joinedFirstServer: true,
	narrator: 0
};

/** options.txt contents for a runtime from runtime.js. */
export function performanceOptions(runtime) {
	const opts = runtime.lwjgl === 2 ? LEGACY : MODERN;
	return Object.entries(opts).map(([k, v]) => `${k}:${v}`).join('\n') + '\n';
}
