import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import poyoBundle from "../../pricing/v1/poyo.json";
import toapisBundle from "../../pricing/v1/toapis.json";
import { decodePoyoPricingFeed } from "../../src/lib/shared/pricing/poyo-feed";
import pair from "../../tests/fixtures/poyo-basis-pair.json";
import {
	canonicalJson,
	loadBundledPricing,
	loadLocalPricing,
	poyoFeedSha256,
	pricingBundledPath,
} from "./local-feed";

const checkout = join(import.meta.dir, "..", "..");

test("the CLI reads each provider's bundled feed under pricing/v1", async () => {
	expect(pricingBundledPath("poyo")).toEndWith(join("pricing", "v1", "poyo.json"));
	expect(pricingBundledPath("toapis")).toEndWith(join("pricing", "v1", "toapis.json"));
	expect<unknown>(await loadBundledPricing("poyo")).toEqual(poyoBundle);
	expect<unknown>(await loadBundledPricing("toapis")).toEqual(toapisBundle);
	const directory = await mkdtemp(join(tmpdir(), "siluet-cli-bundle-"));
	try {
		const now = Date.parse(poyoBundle.confirmedAt);
		const cachePath = join(directory, "poyo.json");
		expect<unknown>(await loadLocalPricing(now, { cachePath })).toEqual(poyoBundle);
		expect(
			await loadLocalPricing(now, { cachePath, bundledPath: join(directory, "missing.json") }),
		).toBeUndefined();
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("the CLI estimates from a bare checkout's bundled files", async () => {
	const directory = await mkdtemp(join(tmpdir(), "siluet-cli-checkout-"));
	try {
		for (const path of [
			"scripts/pricing",
			"src/lib/shared/pricing",
			"src/lib/shared/image-studio/seedream-options.ts",
			"src/lib/shared/media-catalog/custom-size.ts",
			"src/lib/shared/media-catalog/frame-roles.ts",
			"src/lib/shared/media-catalog/seedance-2-frames.ts",
			"src/lib/shared/media-catalog/toapis-mini.ts",
			"src/lib/shared/media-catalog/toapis-nano.ts",
			"src/lib/shared/text.ts",
			"src/lib/shared/video-studio",
			"src/lib/server/services/pricing",
			"pricing/v1",
		]) {
			await cp(join(checkout, path), join(directory, path), { recursive: true });
		}
		const estimate = Bun.spawnSync(
			[process.execPath, "scripts/pricing/estimate.ts", "--model", "z-image"],
			{
				cwd: directory,
				env: { ...process.env, XDG_CACHE_HOME: join(directory, "cache") },
				stderr: "pipe",
			},
		);
		expect(estimate.stderr.toString()).toBe("");
		expect(estimate.exitCode).toBe(0);
		const result: unknown = JSON.parse(estimate.stdout.toString());
		expect(result).not.toMatchObject({ reason: "missing-feed" });
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("canonical JSON sorts every record's keys as jq -S does, numeric keys included", () => {
	const feed = decodePoyoPricingFeed(pair.feed);
	if (!feed) throw new Error("The fixture feed does not decode.");
	expect(canonicalJson({ b: [{ "10": 1, "5": 2, a: 3 }], a: null })).toBe(
		'{"a":null,"b":[{"10":1,"5":2,"a":3}]}',
	);
	const jq = Bun.spawnSync(["jq", "-jcS", "."], { stdin: Buffer.from(JSON.stringify(pair.feed)) });
	expect(jq.exitCode).toBe(0);
	expect(canonicalJson(feed)).toBe(jq.stdout.toString());
	// The fixture records the digest the shell computes, without a trailing LF.
	expect(poyoFeedSha256(feed)).toBe(pair.basis.feedSha256);
	expect(createHash("sha256").update(canonicalJson(feed)).digest("hex")).toBe(
		pair.basis.feedSha256,
	);
});
