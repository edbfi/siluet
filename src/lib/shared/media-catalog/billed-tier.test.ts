import { describe, expect, test } from "bun:test";
import { billedTierOf } from "./billed-tier";
import type { BilledTier } from "./schema";

// Each rule as its form states it (catalog engine spec, "Pricing" and "Patterned sizes").
const flare: BilledTier = {
	preset: "resolution",
	auto: "1K",
	custom: {
		upTo: [
			[1_572_864, "1K"],
			[4_194_304, "2K"],
		],
		above: "4K",
		resolution: "higher",
	},
	disputed: { resolution: "1K", pixelsAbove: 1_572_864 },
};
const ideogram: BilledTier = {
	preset: "2K",
	auto: "2K",
	custom: { upTo: [[4_194_304, "2K"]], above: "4K", resolution: "ignored" },
};
const ideogramEdit: BilledTier = {
	...ideogram,
	auto: { atMost: "4K", only: { field: "quality", values: ["very_low"], tier: "2K" } },
};
const minimax: BilledTier = {
	preset: "resolution",
	auto: "resolution",
	custom: { upTo: [[4_500_000, "2K"]], above: "4K", resolution: "ignored" },
};
const values = ["auto", "1:1", "16:9"];
const of = (rule: BilledTier, size: string, input: Record<string, unknown> = {}) =>
	billedTierOf({ wire: "size", values, billedTier: rule }, { size, ...input });

describe("gpt-image-2.5/2.6 Flare and Sunburst", () => {
	test("auto bills at 1K and a preset at the selected resolution", () => {
		expect(of(flare, "auto", { resolution: "1K" })).toEqual({ tier: "1K", from: "auto" });
		expect(of(flare, "16:9", { resolution: "2K" })).toEqual({ tier: "2K", from: "preset" });
		expect(of(flare, "16:9", { resolution: "4K" })).toEqual({ tier: "4K", from: "preset" });
	});

	test.each<[string, string, unknown]>([
		// 1,572,864 px is 1K inclusive; one pixel above is 2K by pixels, disputed at 1K.
		["71x22153", "1K", { tier: "1K", from: "custom" }],
		["1536x1024", "1K", { tier: "1K", from: "custom" }],
		["5x314573", "1K", { disputed: "2K" }],
		["5x314573", "2K", { tier: "2K", from: "custom" }],
		["1536x1024", "2K", { tier: "2K", from: "custom" }],
		// 4,194,304 px is 2K inclusive; one pixel above is 4K.
		["23x182361", "2K", { tier: "2K", from: "custom" }],
		["2048x2048", "2K", { tier: "2K", from: "custom" }],
		["2048x2048", "1K", { disputed: "2K" }],
		["5x838861", "2K", { tier: "4K", from: "custom" }],
		["5x838861", "1K", { disputed: "4K" }],
		["2560x1920", "2K", { tier: "4K", from: "custom" }],
		// The selected resolution wins when it is higher than the pixels' tier.
		["1024x1024", "4K", { tier: "4K", from: "custom" }],
		["1024x1024", "2K", { tier: "2K", from: "custom" }],
	])("%s at %s", (size, resolution, expected) => {
		expect<unknown>(of(flare, size, { resolution })).toEqual(expected);
	});

	test("a rule that reads the resolution has no tier without a valid one", () => {
		expect(of(flare, "16:9")).toBeUndefined();
		expect(of(flare, "2048x2048", { resolution: "8K" })).toBeUndefined();
		expect(of(flare, "16:9", { resolution: 2 })).toBeUndefined();
	});

	test("an unlisted value or an unfinished custom size has no tier", () => {
		expect(of(flare, "5:4", { resolution: "1K" })).toBeUndefined();
		expect(of(flare, "2048x", { resolution: "1K" })).toBeUndefined();
		expect(of(flare, "", { resolution: "1K" })).toBeUndefined();
	});
});

describe("ideogram-v4.6 and its edit", () => {
	test("auto and the presets are always 2K, whatever else is sent", () => {
		expect(of(ideogram, "auto")).toEqual({ tier: "2K", from: "auto" });
		expect(of(ideogram, "1:1", { resolution: "4K" })).toEqual({ tier: "2K", from: "preset" });
	});

	test.each<[string, unknown]>([
		["23x182361", { tier: "2K", from: "custom" }],
		["2048x2048", { tier: "2K", from: "custom" }],
		["5x838861", { tier: "4K", from: "custom" }],
		["2560x2048", { tier: "4K", from: "custom" }],
	])("a custom %s ignores the resolution", (size, expected) => {
		expect<unknown>(of(ideogram, size, { resolution: "4K" })).toEqual(expected);
		expect<unknown>(of(ideogram, size)).toEqual(expected);
	});

	test("an edit at auto quotes at most 4K, except very_low, which is always 2K", () => {
		expect(of(ideogramEdit, "auto", { quality: "very_low" })).toEqual({ tier: "2K", from: "only" });
		expect(of(ideogramEdit, "auto", { quality: "high" })).toEqual({ atMost: "4K" });
		expect(of(ideogramEdit, "auto")).toEqual({ atMost: "4K" });
		expect(of(ideogramEdit, "16:9", { quality: "high" })).toEqual({ tier: "2K", from: "preset" });
	});
});

describe("minimax-h3-image", () => {
	test("presets and auto follow the resolution; a custom size its pixels alone", () => {
		expect(of(minimax, "1:1", { resolution: "1K" })).toEqual({ tier: "1K", from: "preset" });
		expect(of(minimax, "auto", { resolution: "4K" })).toEqual({ tier: "4K", from: "auto" });
		expect(of(minimax, "7x642857", { resolution: "4K" })).toEqual({ tier: "2K", from: "custom" });
		expect(of(minimax, "3000x1500", { resolution: "1K" })).toEqual({ tier: "2K", from: "custom" });
		expect(of(minimax, "11x409091", { resolution: "1K" })).toEqual({ tier: "4K", from: "custom" });
	});
});

test("a field without a rule has no billed tier", () => {
	expect(billedTierOf({ wire: "size", values }, { size: "auto" })).toBeUndefined();
});
