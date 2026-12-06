import { defineConfig } from "@playwright/test";

// Built-app journeys run in Chromium and Firefox on Linux and also in WebKit on macOS
// (browser key sessions, D8). The design mockups under design/workspace stay Chromium-only.
const mockups = [
	"**/workspace-*.spec.ts",
	"**/composer-inputs.spec.ts",
	"**/gallery-viewer.spec.ts",
	"**/setup-replay.spec.ts",
];
// Ordinary Linux shards leave the Gallery limits file to its dedicated runner.
const dedicated =
	process.env.SILUET_SKIP_GALLERY_LIMITS === "1" ? ["**/browser/gallery-limits.spec.ts"] : [];
export default defineConfig({
	testDir: "./tests/browser",
	use: { trace: "retain-on-failure" },
	projects: [
		{ name: "chromium", use: { browserName: "chromium" }, testIgnore: dedicated },
		{ name: "firefox", use: { browserName: "firefox" }, testIgnore: [...mockups, ...dedicated] },
		...(process.platform === "darwin"
			? [{ name: "webkit", use: { browserName: "webkit" as const }, testIgnore: mockups }]
			: []),
	],
});
