import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import bundledPoyo from "../../pricing/v1/poyo.json";
import bundledToapis from "../../pricing/v1/toapis.json";
import { estimatePrice } from "../../src/lib/shared/pricing/estimate";
import h3Feed from "../../tests/fixtures/h3-rate.json";
import { toapisFeed, toapisRates, toapisSnapshot } from "../../tests/fixtures/toapis-feed";
import { readEstimateArgs } from "./estimate";
import { loadLocalPricing, pricingCachePath } from "./local-feed";

test("a CLI estimate preserves the selected edit and batch", () => {
	const input = readEstimateArgs([
		"--model",
		"seedream-5.5",
		"--operation",
		"edit",
		"--resolution",
		"2K",
		"--references",
		"2",
		"--batch",
		"5",
		"--retries",
		"3",
	]);
	expect(input).toEqual({
		provider: "poyo",
		model: "seedream-5.5",
		operation: "edit",
		options: { resolution: "2K" },
		sourceCount: 2,
		count: 5,
		retryLimit: 3,
	});
});

test("an invalid CLI flag or non-integer count cannot become a default estimate", () => {
	expect(() => readEstimateArgs(["--model", "z-image", "--batch", ""])).toThrow();
	expect(() => readEstimateArgs(["--model", "z-image", "--batch", "1.5"])).toThrow();
	expect(() => readEstimateArgs(["--model", "z-image", "--unknown", "1"])).toThrow();
	expect(() => readEstimateArgs([])).toThrow();
});

test("the offline CLI selects the ToAPIs cache and uses the same tier and attempt semantics", async () => {
	const directory = await mkdtemp(join(tmpdir(), "siluet-cli-pricing-"));
	try {
		const cache = pricingCachePath(directory, "toapis");
		const now = new Date().toISOString();
		const fixture = toapisFeed({
			...toapisSnapshot,
			observedAt: now.replace(/\.\d{3}Z$/, "Z"),
			rates: toapisSnapshot.rates.map((entry) =>
				entry.usd === "0.028" ? { ...entry, usd: "0.03" } : entry,
			),
		});
		await mkdir(dirname(cache), { recursive: true });
		await writeFile(cache, JSON.stringify({ checkedAt: now, feed: fixture }));
		const proc = Bun.spawn(
			[
				process.execPath,
				"run",
				"pricing:estimate",
				"--provider",
				"toapis",
				"--model",
				"doubao-seedream-5-5",
				"--operation",
				"edit",
				"--references",
				"2",
				"--size",
				"2K",
				"--batch",
				"5",
				"--retries",
				"3",
			],
			{
				cwd: new URL("../../", import.meta.url).pathname,
				env: { ...process.env, XDG_CACHE_HOME: directory },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		if (exitCode !== 0) throw new Error(stderr);
		expect(JSON.parse(stdout)).toMatchObject({
			status: "known",
			unit: "toapis_credit",
			// The 2K tier at $0.03 plus two references at $0.0064 each.
			perRequest: "8.56",
			batch: "42.8",
			maxAttempts: 20,
			source: { scope: "public-advertised" },
		});
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("the CLI distinguishes image, mixed and unspecified Seedance sources", () => {
	const args = ["--provider", "toapis", "--model", "seedance-2-5", "--resolution", "720p"];
	const now = Date.parse("2026-11-21T12:00:00Z");
	for (const [media, usd] of [
		[["--source-kind", "image"], "10"],
		[["--source-kind", "image", "--source-kind", "video"], "6"],
	] as const) {
		expect(estimatePrice(toapisRates, readEstimateArgs([...args, ...media]), now)).toMatchObject({
			status: "unknown",
			reason: "token-usage-unknown",
			advertisedUnitRate: { usd },
		});
	}
	expect(
		estimatePrice(toapisRates, readEstimateArgs([...args, "--references", "1"]), now),
	).toMatchObject({
		status: "unknown",
		reason: "unsupported-input",
	});
	// Seedance is billed by resolution, so a request without one has no advertised rate.
	expect(
		estimatePrice(
			toapisRates,
			readEstimateArgs(["--provider", "toapis", "--model", "seedance-2-5"]),
			now,
		),
	).toMatchObject({ status: "unknown", reason: "rate-unavailable" });
	expect(() => readEstimateArgs([...args, "--source-kind", "file"])).toThrow();
	expect(() =>
		readEstimateArgs([...args, "--references", "2", "--source-kind", "image"]),
	).toThrow();
});

test("the release bundles estimate both providers offline with an empty cache", async () => {
	const directory = await mkdtemp(join(tmpdir(), "siluet-bundled-rates-"));
	try {
		for (const [provider, args, credits] of [
			[
				"poyo",
				[
					"--model",
					"seedream-5.5",
					"--resolution",
					"2K",
					"--operation",
					"edit",
					"--references",
					"2",
				],
				"10.2",
			],
			["poyo", ["--model", "h3-max", "--resolution", "768p"], "80"],
			["toapis", ["--model", "doubao-seedream-5-5", "--size", "2K"], "5.6"],
		] as const) {
			// One hour after that provider's bundle was confirmed or observed.
			const now =
				Date.parse(provider === "poyo" ? bundledPoyo.confirmedAt : bundledToapis.observedAt) +
				3_600_000;
			const feed = await loadLocalPricing(now, {
				provider,
				cachePath: pricingCachePath(directory, provider),
			});
			const input = readEstimateArgs(["--provider", provider, ...args]);
			expect(estimatePrice(feed, input, now)).toMatchObject({
				status: "known",
				perRequest: credits,
			});
			// H3 Max's 1080p default has no bundled rate, so its bare estimate is unknown.
			if (provider === "poyo" && args[1] === "h3-max")
				expect(
					estimatePrice(feed, readEstimateArgs(["--provider", provider, "--model", "h3-max"]), now),
				).toMatchObject({ status: "unknown" });
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("a CLI request quotes 768p at 80 credits; H3 Max's 1080p default is unknown", async () => {
	const directory = await mkdtemp(join(tmpdir(), "siluet-h3-rates-"));
	try {
		const cache = pricingCachePath(directory, "poyo");
		await mkdir(dirname(cache), { recursive: true });
		// A later cached confirmation of the bundled revision with h3-rate.json's H3 Max rates.
		// The same revision with other rates is a conflict, so the bundled feed is read, and it
		// publishes 480p and 768p only.
		const confirmedAt = new Date(Date.parse(bundledPoyo.confirmedAt) + 3_600_000)
			.toISOString()
			.replace(".000Z", "Z");
		const confirmed = {
			...bundledPoyo,
			confirmedAt,
			rates: { ...bundledPoyo.rates, "h3-max": h3Feed.rates["h3-max"] },
		};
		await writeFile(cache, JSON.stringify({ checkedAt: confirmedAt, feed: confirmed }));
		const now = Date.parse(confirmedAt) + 86_400_000;
		const feed = await loadLocalPricing(now, {
			provider: "poyo",
			cachePath: cache,
		});
		const defaults = readEstimateArgs(["--model", "h3-max"]);
		expect(defaults.options).toEqual({
			duration: 5,
			resolution: "1080p",
			aspect_ratio: "16:9",
			enable_safety_checker: false,
		});
		expect(estimatePrice(feed, defaults, now)).toMatchObject({
			status: "unknown",
			reason: "unsupported-input",
		});
		const lower = readEstimateArgs(["--model", "h3-max", "--resolution", "768p"]);
		expect(estimatePrice(feed, lower, now)).toMatchObject({ status: "known", perRequest: "80" });
		const ten = readEstimateArgs(["--model", "h3-max", "--duration", "10", "--resolution", "480p"]);
		expect(estimatePrice(feed, ten, now)).toMatchObject({ status: "known", perRequest: "100" });
		expect(
			estimatePrice(feed, readEstimateArgs(["--model", "h3-max", "--references", "1"]), now),
		).toMatchObject({ status: "unknown", reason: "unsupported-input" });
		expect(() => readEstimateArgs(["--model", "h3-max", "--duration", "5.5"])).toThrow(
			"--duration",
		);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
