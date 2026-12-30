// Microsoft account sign-in for Minecraft: MSA (auth code + PKCE, in a popup)
// → Xbox Live → XSTS → Minecraft services → ownership + profile.
// The same chain Prism uses (launcher/minecraft/auth/steps/*).
//
// Microsoft and Xbox endpoints allow CORS, so the browser calls them directly.
// api.minecraftservices.com does not, so those calls go through the dev
// server's /relay/mcapi/, which forwards them and stores nothing.

import { CONFIG } from './config.js';

const AUTHORIZE = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize';
const TOKEN = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token';
const SCOPE = 'XboxLive.signin offline_access';
const MCAPI = '/relay/mcapi/';
const STORE_KEY = 'prism-web.account';

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const redirectUri = () => new URL('/auth.html', location.origin).href;

export function isConfigured() {
	return Boolean(CONFIG.msaClientId);
}

// ---- storage ---------------------------------------------------------------
// Per-browser convenience. The refresh token lets us skip the popup next time.
// localStorage is readable by any script on this origin, which is acceptable
// for a localhost dev tool; a hosted build should keep it out of reach of
// third-party scripts (or not persist it at all).

export function loadAccount() {
	try {
		return JSON.parse(localStorage.getItem(STORE_KEY));
	} catch {
		return null;
	}
}

function saveAccount(acc) {
	try {
		localStorage.setItem(STORE_KEY, JSON.stringify(acc));
	} catch {}
}

export function signOut() {
	try {
		localStorage.removeItem(STORE_KEY);
	} catch {}
}

// ---- MSA -------------------------------------------------------------------

async function popupForCode() {
	const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
	const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
	const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
	const url = new URL(AUTHORIZE);
	url.search = new URLSearchParams({
		client_id: CONFIG.msaClientId,
		response_type: 'code',
		redirect_uri: redirectUri(),
		scope: SCOPE,
		code_challenge: challenge,
		code_challenge_method: 'S256',
		state,
		prompt: 'select_account'
	});
	const popup = window.open(url, 'prism-web-login', 'width=500,height=650');
	if (!popup) throw new Error('The sign-in popup was blocked');

	const msg = await new Promise((resolve, reject) => {
		const onMsg = (e) => {
			if (e.origin !== location.origin || e.data?.type !== 'prism-web-auth') return;
			cleanup();
			resolve(e.data);
		};
		const timer = setInterval(() => {
			if (popup.closed) {
				cleanup();
				reject(new Error('Sign-in window was closed'));
			}
		}, 500);
		const cleanup = () => {
			window.removeEventListener('message', onMsg);
			clearInterval(timer);
		};
		window.addEventListener('message', onMsg);
	});
	if (msg.error) throw new Error(`Microsoft sign-in failed: ${msg.error}: ${msg.description ?? ''}`);
	if (msg.state !== state) throw new Error('Sign-in state mismatch');
	return { code: msg.code, verifier };
}

async function msaToken(params) {
	const r = await fetch(TOKEN, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({ client_id: CONFIG.msaClientId, scope: SCOPE, redirect_uri: redirectUri(), ...params })
	});
	const j = await r.json();
	if (!r.ok) throw new Error(`Microsoft token error: ${j.error_description ?? j.error ?? r.status}`);
	return j;
}

// ---- Xbox / Minecraft ------------------------------------------------------

async function postJSON(url, body, headers = {}) {
	const r = await fetch(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
		body: JSON.stringify(body)
	});
	const text = await r.text();
	let j = null;
	try {
		j = JSON.parse(text);
	} catch {}
	return { ok: r.ok, status: r.status, j, text };
}

const XSTS_ERRORS = {
	2148916233: "This Microsoft account doesn't have an Xbox profile yet. Sign in once at minecraft.net to create one.",
	2148916235: 'Xbox Live is not available in your country/region.',
	2148916236: 'This account needs adult verification (South Korea).',
	2148916237: 'This account needs adult verification (South Korea).',
	2148916238: 'This is a child account; an adult must add it to a Microsoft family first.'
};

async function minecraftLogin(msaAccess) {
	const xbl = await postJSON('https://user.auth.xboxlive.com/user/authenticate', {
		Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `d=${msaAccess}` },
		RelyingParty: 'http://auth.xboxlive.com',
		TokenType: 'JWT'
	});
	if (!xbl.ok) throw new Error(`Xbox Live auth failed (${xbl.status})`);

	const xsts = await postJSON('https://xsts.auth.xboxlive.com/xsts/authorize', {
		Properties: { SandboxId: 'RETAIL', UserTokens: [xbl.j.Token] },
		RelyingParty: 'rp://api.minecraftservices.com/',
		TokenType: 'JWT'
	});
	if (!xsts.ok) throw new Error(XSTS_ERRORS[xsts.j?.XErr] ?? `XSTS auth failed (${xsts.status} ${xsts.j?.XErr ?? ''})`);
	const uhs = xsts.j.DisplayClaims.xui[0].uhs;
	const xid = xsts.j.DisplayClaims.xui[0].xid ?? '0';

	const mc = await postJSON(`${MCAPI}authentication/login_with_xbox`, { identityToken: `XBL3.0 x=${uhs};${xsts.j.Token}` });
	if (!mc.ok) {
		// Mojang only accepts Azure app IDs it has approved for this API.
		if (mc.status === 403)
			throw new Error(
				`Minecraft services refused this app registration (403). New Azure app IDs must be approved by Mojang first: https://aka.ms/mce-reviewappid. ${mc.text.slice(0, 200)}`
			);
		throw new Error(`Minecraft login failed (${mc.status}): ${mc.text.slice(0, 200)}`);
	}
	const mcToken = mc.j.access_token;
	const auth = { Authorization: `Bearer ${mcToken}` };

	const ent = await fetch(`${MCAPI}entitlements/mcstore`, { headers: auth }).then((r) => r.json());
	const owns = (ent.items ?? []).some((i) => i.name === 'game_minecraft' || i.name === 'product_minecraft');

	let profile = null;
	const pr = await fetch(`${MCAPI}minecraft/profile`, { headers: auth });
	if (pr.ok) profile = await pr.json(); // 404: owns the game but hasn't picked a name yet

	return { mcToken, mcExpires: Date.now() + mc.j.expires_in * 1000, xuid: xid, owns, profile };
}

// ---- public API ------------------------------------------------------------

/** Interactive sign-in (needs a user gesture for the popup). */
export async function signIn() {
	if (!isConfigured()) throw new Error('Set msaClientId in web/js/config.js first (see README, "Accounts")');
	const { code, verifier } = await popupForCode();
	const msa = await msaToken({ grant_type: 'authorization_code', code, code_verifier: verifier });
	const mc = await minecraftLogin(msa.access_token);
	const acc = { refreshToken: msa.refresh_token, ...mc };
	saveAccount(acc);
	return acc;
}

/** Returns a fresh account (refreshing tokens if needed) or null. */
export async function currentAccount() {
	const acc = loadAccount();
	if (!acc || !isConfigured()) return null;
	if (acc.mcExpires > Date.now() + 5 * 60 * 1000) return acc;
	const msa = await msaToken({ grant_type: 'refresh_token', refresh_token: acc.refreshToken });
	const mc = await minecraftLogin(msa.access_token);
	const fresh = { refreshToken: msa.refresh_token ?? acc.refreshToken, ...mc };
	saveAccount(fresh);
	return fresh;
}

/** Converts Mojang's undashed UUID to the dashed form the game expects. */
export function dashedUUID(id) {
	return id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}
