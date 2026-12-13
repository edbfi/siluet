import { defineConfig } from "@playwright/test";

const mockups = [
	"**/workspace-*.spec.ts",
	"**/composer-inputs.spec.ts",
	"**/gallery-viewer.spec.ts",
	"**/setup-replay.spec.ts",
];

// Only Chromium needs to wait through paced server transfers and real retry deadlines.
const secondary = { testIgnore: mockups, grepInvert: /@server-timing/ };

export default defineConfig({
	testDir: "./tests/browser",
	use: { trace: "retain-on-failure" },
	projects: [
		{ name: "chromium", use: { browserName: "chromium" } },
		{ name: "firefox", use: { browserName: "firefox" }, ...secondary },
		...(process.platform === "darwin" || process.env.SILUET_WEBKIT === "1"
			? [{ name: "webkit", use: { browserName: "webkit" as const }, ...secondary }]
			: []),
	],
});
