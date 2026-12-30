// Local configuration.
//
// msaClientId: the "Application (client) ID" of your own Azure app registration.
// Register it as a "Single-page application" with redirect URI
// http://localhost:8000/auth.html, for "Personal Microsoft accounts only".
// Mojang must also approve the ID for Minecraft services:
// https://aka.ms/mce-reviewappid (until then, sign-in stops with a 403).
export const CONFIG = {
	msaClientId: 'fa49635e-13b8-47ac-be07-4f354e89e628'
};
