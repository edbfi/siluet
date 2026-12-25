import { defineConfig } from "@playwright/test";

const webkit = process.platform === "darwin" || process.env.SILUET_WEBKIT === "1";

export default defineConfig({
	testDir: "./tests/browser",
	fullyParallel: true,
	use: { trace: "retain-on-failure" },
	projects: [
		{ name: "chromium", use: { browserName: "chromium" } },
		{ name: "firefox", use: { browserName: "firefox" } },
		...(webkit ? [{ name: "webkit", use: { browserName: "webkit" as const } }] : []),
	],
});
