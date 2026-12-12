import { defineConfig } from "@playwright/test";

// Linux WebKit is opt-in so the default local smoke run needs only Chromium and Firefox.
// CI also checks browser-key journeys on WebKit and media playback on macOS (D8).
const mockups = [
	"**/workspace-*.spec.ts",
	"**/composer-inputs.spec.ts",
	"**/gallery-viewer.spec.ts",
	"**/setup-replay.spec.ts",
];
// The dedicated Linux lane runs Gallery limits and the local WebP and GIF Save retry journeys.
const dedicated =
	process.env.SILUET_SKIP_GALLERY_LANE === "1"
		? [
				"**/browser/gallery-limits.spec.ts",
				"**/browser/qwen-webp.spec.ts",
				"**/browser/bria-gif.spec.ts",
			]
		: [];
export default defineConfig({
	testDir: "./tests/browser",
	use: { trace: "retain-on-failure" },
	projects: [
		{ name: "chromium", use: { browserName: "chromium" }, testIgnore: dedicated },
		{ name: "firefox", use: { browserName: "firefox" }, testIgnore: [...mockups, ...dedicated] },
		...(process.platform === "darwin" || process.env.SILUET_WEBKIT === "1"
			? [{ name: "webkit", use: { browserName: "webkit" as const }, testIgnore: mockups }]
			: []),
	],
});
