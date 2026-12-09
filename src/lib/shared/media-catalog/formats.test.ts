import { expect, test } from "bun:test";
import { expectedImageType, offeredFormats } from "./formats";
import { gptImage25Page } from "./toapis/gpt-image-2.5";
import { gptImage25OfficialPage } from "./toapis/gpt-image-2.5-official";
import { seedream55Descriptor, seedream55Page } from "./toapis/seedream-5.5";

test("a row offers only its schema's formats that Gallery saves, verbatim and never gif", () => {
	expect(offeredFormats({ values: ["png", "jpeg", "webp", "gif"], default: "png" })).toEqual({
		state: "offered",
		values: ["png", "jpeg", "webp"],
		preselected: "png",
	});
	// `jpg` stays `jpg`, beside `jpeg` when a schema lists both.
	expect(offeredFormats({ values: ["png", "jpg", "jpeg", "webp"], default: "png" })).toMatchObject({
		values: ["png", "jpg", "jpeg", "webp"],
	});
	// Only exact wire values Gallery saves: no case folding, no other types.
	expect(offeredFormats({ values: ["PNG", "gif", "svg", "heic", "jpeg"] })).toMatchObject({
		values: ["jpeg"],
	});
});

test("a format option offers something, is unsavable, or is absent; it never offers nothing", () => {
	expect(offeredFormats({ values: ["gif"], default: "gif" })).toEqual({
		state: "unsavable",
		reason: "Gallery saves none of its output formats",
	});
	expect(offeredFormats({ values: [] })).toEqual({
		state: "unsavable",
		reason: "Gallery saves none of its output formats",
	});
	expect(offeredFormats({ pending: "uses oneOf" })).toEqual({
		state: "unsavable",
		reason: "uses oneOf",
	});
	expect(offeredFormats(undefined)).toEqual({ state: "none" });
	for (const evidence of [{ values: ["gif"] }, { values: [] }, { pending: "x" }, undefined])
		expect(() => offeredFormats(evidence)).not.toThrow();
});

test("the effective default is preselected only when Gallery saves it; otherwise the first offered format", () => {
	const preselected = (evidence: Parameters<typeof offeredFormats>[0]) => {
		const formats = offeredFormats(evidence);
		return formats.state === "offered" ? formats.preselected : null;
	};
	expect(preselected({ values: ["jpeg", "png"], default: "jpeg" })).toBe("jpeg");
	expect(preselected({ values: ["jpeg", "png", "webp"], default: "png" })).toBe("png");
	// Unresolved: the composer preselects an offered format and sends it.
	expect(preselected({ values: ["png", "jpg"] })).toBe("png");
	expect(preselected({ values: ["gif", "webp", "png"], default: "gif" })).toBe("webp");
});

test("Review's expected type follows the format the request sends, or is the provider's choice", () => {
	expect(expectedImageType("jpg")).toEqual({ format: "jpg", type: "image/jpeg", name: "JPEG" });
	expect(expectedImageType("jpeg")).toEqual({ format: "jpeg", type: "image/jpeg", name: "JPEG" });
	expect(expectedImageType("png")).toEqual({ format: "png", type: "image/png", name: "PNG" });
	expect(expectedImageType("webp")).toEqual({ format: "webp", type: "image/webp", name: "WebP" });
	expect(expectedImageType(undefined)).toBeNull();
	expect(() => expectedImageType("gif")).toThrow();
});

test("the ToAPIs Seedream 5.5 page records its formats with the quote and page digest", () => {
	expect(seedream55Page.models).toEqual(["doubao-seedream-5-5"]);
	expect(seedream55Page.accessed).toBe("2026-12-09");
	expect(seedream55Page.markdownSha256).toBe(
		"fe5805e163b2e64116a9965e191eb59ce389980086dd89f973bd6f3c7c903226",
	);
	expect(seedream55Page.outputFormat.quote).toContain(
		"Accepts `png` or `jpeg`, defaulting to `png`",
	);
	expect(offeredFormats(seedream55Page.outputFormat)).toEqual({
		state: "offered",
		values: ["png", "jpeg"],
		preselected: "png",
	});
});

test("the re-bound Seedream 5.5 page declares disable_nsfw by eligibility and documents no fallback", () => {
	expect(seedream55Descriptor.markdownSha256).toBe(seedream55Page.markdownSha256);
	expect(seedream55Descriptor.d4).toEqual({
		state: "declared",
		accountRegion: true,
		quote: {
			line: 46,
			quote:
				"- `false`: Allow NSFW content generation (subject to account and regional eligibility)",
		},
	});
	const { d4 } = seedream55Descriptor;
	const quotes = [
		...(d4.state === "declared" ? [d4.quote] : []),
		...seedream55Descriptor.fields.map((field) => field.quote),
	].map(({ quote }) => quote);
	expect(quotes.some((quote) => /fallback/i.test(quote))).toBe(false);
});

test("ToAPIs GPT Image 2.5 Official delivers PNG for a WebP request on both IDs", () => {
	const official = gptImage25OfficialPage.fields.find(({ wire }) => wire === "output_format");
	expect(official?.quote.quote).toContain("`webp` requests automatically fall back to `png`");
	for (const model of gptImage25OfficialPage.models) {
		expect(expectedImageType("webp", { provider: "toapis", model })).toEqual({
			format: "webp",
			type: "image/png",
			name: "PNG",
		});
		expect(expectedImageType("webp", { provider: "poyo", model })?.type).toBe("image/webp");
	}
	for (const model of gptImage25Page.models)
		expect(expectedImageType("webp", { provider: "toapis", model })?.type).toBe("image/webp");
});
