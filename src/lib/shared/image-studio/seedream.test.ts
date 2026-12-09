import { expect, test } from "bun:test";
import { offeredFormats } from "../media-catalog/formats";
import rows from "../media-catalog/poyo-rows.json";
import { seedream55Page } from "../media-catalog/toapis/seedream-5.5";
import { parseReferenceUrl, referenceFileError } from "./references";
import * as seedreamModule from "./seedream";
import {
	buildSeedreamRequest,
	createSeedreamDraft,
	seedreamFormats,
	switchSeedreamDraft,
	validateSeedreamDraft,
} from "./seedream";

const prompt = "Blend the two references on a transparent background.";
const remoteUrl = "https://images.example.com/private/ref?signature=fixture";

function remoteReference() {
	const reference = parseReferenceUrl(remoteUrl);
	if (!reference) throw new Error("Expected a valid reference URL");
	return reference;
}

test("Poyo.ai requests one text-to-image generation with nested options and no references", () => {
	// https://docs.poyo.ai/api-manual/image-series/seedream-5-5
	const draft = createSeedreamDraft("poyo");
	draft.prompt = ` ${prompt} `;
	draft.options.aspectRatio = "21:9";
	draft.options.resolution = "1.5K";
	draft.options.background = "opaque";
	draft.options.outputFormat = "jpeg";

	const result = validateSeedreamDraft(draft);
	expect(result.ok).toBe(true);
	if (!result.ok) throw new Error("Expected a valid Poyo.ai request");
	expect(buildSeedreamRequest(result.input, () => "[reference]")).toEqual({
		method: "POST",
		url: "https://api.poyo.ai/api/generate/submit",
		body: {
			model: "seedream-5.5",
			input: {
				prompt,
				size: "21:9",
				resolution: "1.5K",
				background: "opaque",
				output_format: "jpeg",
				enable_safety_checker: false,
			},
		},
	});
});

test("Poyo.ai edits use automatic framing and keep mixed references in order", () => {
	const draft = createSeedreamDraft("poyo", "edit");
	draft.prompt = prompt;
	draft.references = [
		remoteReference(),
		{ kind: "file", file: new File(["image"], "front.png", { type: "image/png" }) },
	];
	const result = validateSeedreamDraft(draft);
	if (!result.ok) throw new Error("Expected a valid Poyo.ai edit");
	expect(result.input.references).toEqual(draft.references);
	expect(
		buildSeedreamRequest(result.input, (reference) =>
			reference.kind === "url" ? reference.url : "[local upload]",
		).body,
	).toEqual({
		model: "seedream-5.5",
		input: {
			prompt,
			size: "auto",
			resolution: "2K",
			background: "auto",
			output_format: "png",
			enable_safety_checker: false,
			image_urls: [remoteUrl, "[local upload]"],
		},
	});
});

test("ToAPIs maps exact dimensions and watermark for one edit with top-level references", () => {
	// https://docs.toapis.com/docs/en/api-reference/images/seedream-5.5/generation
	const draft = createSeedreamDraft("toapis", "edit");
	draft.prompt = prompt;
	draft.options.sizeMode = "pixels";
	draft.options.width = 2560;
	draft.options.height = 1440;
	draft.options.background = "transparent";
	draft.options.watermark = true;
	draft.references = [remoteReference()];

	const result = validateSeedreamDraft(draft);
	if (!result.ok) throw new Error("Expected a valid ToAPIs edit");
	expect(buildSeedreamRequest(result.input, () => "[remote URL]")).toEqual({
		method: "POST",
		url: "https://toapis.com/v1/images/generations",
		body: {
			model: "doubao-seedream-5-5",
			prompt,
			size: "2560x1440",
			disable_nsfw: false,
			metadata: { background: "transparent", output_format: "png", watermark: true },
			image_urls: ["[remote URL]"],
		},
	});
});

test("ToAPIs generation uses the selected tier and omits edit-only fields", () => {
	const draft = createSeedreamDraft("toapis");
	draft.prompt = "A";
	draft.options.resolution = "1K";
	const result = validateSeedreamDraft(draft);
	if (!result.ok) throw new Error("Expected a valid ToAPIs generation");
	expect(
		buildSeedreamRequest(result.input, () => {
			throw new Error("Unexpected reference");
		}).body,
	).toEqual({
		model: "doubao-seedream-5-5",
		prompt: "A",
		size: "1K",
		disable_nsfw: false,
		metadata: { background: "auto", output_format: "png", watermark: false },
	});
});

test("provider and operation switches clear media, default their options and retain the prompt", () => {
	const draft = createSeedreamDraft("toapis", "edit");
	draft.prompt = prompt;
	draft.options.watermark = true;
	draft.references = [remoteReference()];

	const poyo = switchSeedreamDraft(draft, "poyo");
	expect(poyo).toMatchObject({
		provider: "poyo",
		operation: "edit",
		prompt,
		references: [],
		options: { aspectRatio: "auto", watermark: false },
	});
	expect(validateSeedreamDraft(poyo)).toMatchObject({
		ok: false,
		errors: { references: expect.any(String) },
	});
	const generation = switchSeedreamDraft(poyo, "poyo", "generate");
	expect(generation).toMatchObject({
		operation: "generate",
		prompt,
		references: [],
		options: { aspectRatio: "1:1" },
	});
	expect(validateSeedreamDraft(generation, ["toapis"])).toMatchObject({
		ok: false,
		errors: { provider: expect.any(String) },
	});
});

test("draft validation catches out-of-range prompts, generation auto framing and transparent JPEG", () => {
	const draft = createSeedreamDraft("poyo");
	draft.prompt = "four";
	draft.options.aspectRatio = "auto";
	draft.options.background = "transparent";
	draft.options.outputFormat = "jpeg";

	expect(validateSeedreamDraft(draft)).toMatchObject({
		ok: false,
		errors: {
			prompt: expect.any(String),
			size: expect.any(String),
			outputFormat: expect.any(String),
		},
	});
	draft.prompt = "é".repeat(5001);
	expect(validateSeedreamDraft(draft)).toMatchObject({
		ok: false,
		errors: { prompt: expect.any(String) },
	});
	draft.prompt = "🙂".repeat(5000);
	draft.options.aspectRatio = "1:1";
	draft.options.outputFormat = "png";
	expect(validateSeedreamDraft(draft).ok).toBe(true);
});

test("Poyo.ai counts Unicode code points at the inclusive prompt boundaries", () => {
	const draft = createSeedreamDraft("poyo");
	draft.prompt = "🛶".repeat(4);
	expect(validateSeedreamDraft(draft).ok).toBe(false);
	draft.prompt = "🛶".repeat(5);
	expect(validateSeedreamDraft(draft).ok).toBe(true);
	draft.prompt = "🛶".repeat(5000);
	expect(validateSeedreamDraft(draft).ok).toBe(true);
	draft.prompt += "🛶";
	expect(validateSeedreamDraft(draft).ok).toBe(false);
});

test.each([
	[1280, 720, true],
	[2210, 2092, true],
	[3840, 240, true],
	[3841, 240, false],
	[1280, 719, false],
	[2210, 2093, true],
	[2880, 2880, true],
	[3840, 2160, true],
	[3841, 2160, false],
	[1280.5, 720, false],
	[undefined, 1080, false],
])("ToAPIs dimensions %s×%s have validity %s", (width, height, valid) => {
	const draft = createSeedreamDraft("toapis");
	draft.prompt = prompt;
	Object.assign(draft.options, { sizeMode: "pixels", width, height });
	expect(validateSeedreamDraft(draft).ok).toBe(valid);
});

test("edits require one to ten references and reject invalid staged references", () => {
	const draft = createSeedreamDraft("poyo", "edit");
	draft.prompt = prompt;
	expect(validateSeedreamDraft(draft)).toMatchObject({
		ok: false,
		errors: { references: expect.any(String) },
	});
	draft.references = Array.from({ length: 10 }, remoteReference);
	expect(validateSeedreamDraft(draft).ok).toBe(true);
	draft.references = [...draft.references, remoteReference()];
	expect(validateSeedreamDraft(draft)).toMatchObject({
		ok: false,
		errors: { references: expect.any(String) },
	});
	draft.references = [
		{ kind: "url", hostname: "images.example.com", url: "http://127.0.0.1/a.jpg" },
	];
	expect(validateSeedreamDraft(draft)).toMatchObject({
		ok: false,
		errors: { references: expect.any(String) },
	});
});

test("a review input retains its validated prompt and ordered references as the draft changes", () => {
	const draft = createSeedreamDraft("poyo", "edit");
	draft.prompt = prompt;
	draft.references = [remoteReference()];
	const result = validateSeedreamDraft(draft);
	if (!result.ok) throw new Error("Expected a valid Poyo.ai edit");

	draft.prompt = "A different prompt";
	draft.references.splice(0, 1);
	expect(result.input.prompt).toBe(prompt);
	expect(result.input.references).toEqual([remoteReference()]);
});

test("reference URL validation preserves signed paths, identifies the host and rejects private addresses", () => {
	expect(parseReferenceUrl(`  ${remoteUrl}  `)).toEqual({
		kind: "url",
		url: remoteUrl,
		hostname: "images.example.com",
	});
	expect(parseReferenceUrl("http://images.example.com/image")).not.toBeNull();
	expect(parseReferenceUrl("http://[2606:4700::1]/image")).not.toBeNull();
	for (const value of [
		"data:image/png;base64,AA==",
		"ftp://images.example.com/image",
		"https:images.example.com/image",
		"https:///images.example.com/image",
		"http://user:pass@images.example.com/image",
		"http://localhost/image",
		"http://images.example.test/image",
		"http://printer.service.arpa/image",
		"http://SERVICE.ARPA./image",
		"http://assets.invalid/image",
		"http://fixture.example/image",
		"http://site.onion/image",
		"http://media.alt/image",
		"http://ipv4only.arpa/image",
		"http://resolver.arpa/image",
		"http://dns.RESOLVER.ARPA./image",
		"http://1.0.0.127.in-addr.arpa/image",
		"http://home.arpa/image",
		"http://192.88.99.2/image",
		"http://127.1/image",
		"http://192.168.1.1/image",
		"http://169.254.169.254/image",
		"http://[::1]/image",
		"http://[2::1]/image",
		"http://[03ff::1]/image",
		"http://[::ffff:7f00:1]/image",
		"http://[fc00::1]/image",
	])
		expect(parseReferenceUrl(value)).toBeNull();
});

// https://www.iana.org/assignments/iana-ipv6-special-registry
// https://www.iana.org/assignments/ipv6-unicast-address-assignments
test.each([
	"2001:2::1",
	"2001:1::4",
	"2001:10::1",
	"2001::1",
	"2001:db8::1",
	"2002:c000:201::1",
	"3ffe::1",
	"3fff:fff::1",
	"2fff::1",
	"2001:1000::1",
	"2003:4000::1",
	"2610:200::1",
	"64:ff9b::7f00:1",
])("rejects non-public IPv6 literal %s", (address) => {
	expect(parseReferenceUrl(`https://[${address}]/image`)).toBeNull();
});

test.each([
	"2001:1::3",
	"2001:3::1",
	"2001:4:112::1",
	"2001:2f::1",
	"2001:30::1",
	"2001:200::1",
	"2001:4860:4860::8888",
	"2003:3fff::1",
	"2410::1",
	"2606:4700::1",
	"2610:1ff::1",
	"2620:4f:8000::1",
	"2c0f:ffff::1",
])("accepts eligible public IPv6 literal %s", (address) => {
	expect(parseReferenceUrl(`https://[${address}]/image`)).toMatchObject({
		hostname: `[${address}]`,
	});
});

test("reference file validation applies each provider’s formats and decimal byte cap", () => {
	// https://docs.poyo.ai/api-manual/image-series/seedream-5-5
	// https://docs.toapis.com/docs/en/api-reference/images/seedream-5.5/generation
	// https://docs.toapis.com/docs/en/api-reference/uploads/images
	const webp = { name: "REF.WEBP", type: "", size: 10_000_000 };
	expect(referenceFileError("poyo", webp)).toBeNull();
	expect(referenceFileError("poyo", { ...webp, size: 10_000_001 })).toMatch(/10 MB/);
	expect(referenceFileError("toapis", { ...webp, size: 30_000_000 })).toBeNull();
	expect(referenceFileError("toapis", { ...webp, size: 30_000_001 })).toMatch(/30 MB/);
	expect(referenceFileError("poyo", { ...webp, type: "image/gif" })).toBe(
		"Choose a non-empty image. Supported files are JPEG or PNG up to 16 MiB, or WebP up to 10 MB.",
	);
	expect(referenceFileError("toapis", { ...webp, name: "ref.gif", type: "image/gif" })).toBeNull();
	expect(referenceFileError("toapis", { ...webp, type: "image/svg+xml" })).not.toBeNull();
	expect(referenceFileError("poyo", { ...webp, size: 0 })).not.toBeNull();
});

test.each(["poyo", "toapis"] as const)(
	"%s Seedream offers and preselects the formats its row data documents, and refuses any other",
	(provider) => {
		const formats = seedreamFormats(provider);
		// The composer offers what the pure projection of the row's own data offers, the same
		// call the verified options make for Poyo.ai.
		type Option = {
			field: string;
			domain: { values?: unknown[] };
			default: { state: string; value?: unknown };
		};
		const row = rows.rows.find((candidate) => candidate.model === "seedream-5.5");
		const option = (row?.options as Option[] | undefined)?.find(
			(candidate) => candidate.field === "output_format",
		);
		const poyo = {
			values: option?.domain.values as string[],
			...(option?.default.state === "resolved" && { default: option.default.value as string }),
		};
		expect<unknown>({ state: "offered", ...formats }).toEqual(
			offeredFormats(provider === "poyo" ? poyo : seedream55Page.outputFormat),
		);
		expect(formats).toEqual({ values: ["png", "jpeg"], preselected: "png" });
		const draft = { ...createSeedreamDraft(provider), prompt };
		expect(draft.options.outputFormat).toBe(formats.preselected as string);
		for (const format of ["jpg", "webp", "gif", "PNG"]) {
			draft.options.outputFormat = format;
			expect(validateSeedreamDraft(draft)).toMatchObject({
				ok: false,
				errors: { outputFormat: "Choose an output format this model offers." },
			});
		}
		draft.options.outputFormat = "jpeg";
		const result = validateSeedreamDraft(draft);
		if (!result.ok) throw new Error("Expected a valid request");
		const { body } = buildSeedreamRequest(result.input, () => "[reference]");
		expect("input" in body ? body.input : body.metadata).toMatchObject({ output_format: "jpeg" });
	},
);

test("Seedream's provider names and type live in the catalog-free options module", async () => {
	const options = await import("./seedream-options");
	expect(options.seedreamProviderNames).toEqual({ poyo: "Poyo.ai", toapis: "ToAPIs" });
	expect(Object.keys(seedreamModule)).not.toContain("seedreamProviderNames");
	for (const name of ["poyoAspectRatios", "seedreamResolutions", "seedreamBackgrounds"])
		expect(Object.keys(seedreamModule)).not.toContain(name);
});

test("ToAPIs Seedream starts at 3K, prices tier framing separately and caps its prompt", () => {
	const draft = createSeedreamDraft("toapis");
	draft.prompt = "🌿".repeat(5000);
	expect(draft.options.resolution).toBe("3K");
	draft.options.toapisRatio = "21:9";
	const result = validateSeedreamDraft(draft);
	if (!result.ok) throw new Error("Expected a valid 3K tier");
	expect(buildSeedreamRequest(result.input, () => "").body).toMatchObject({
		size: "3K",
		aspect_ratio: "21:9",
	});
	draft.prompt += "a";
	expect(validateSeedreamDraft(draft)).toMatchObject({
		ok: false,
		errors: { prompt: expect.any(String) },
	});
});

test("ToAPIs Seedream 5.5 bodies stay ordinary: no n, no auto size and no layer fields", () => {
	// Reviewed 2026-12-09, https://docs.toapis.com/docs/en/api-reference/images/seedream-5.5/generation
	// line 147: "When `layer_decomposition=true` is not enabled, `max_images`,
	// `layer_decomposition_options`, and `size="auto"` are disallowed"; line 74: `n` is strictly 1.
	const allowed = [
		"model",
		"prompt",
		"size",
		"resolution",
		"aspect_ratio",
		"disable_nsfw",
		"metadata",
		"image_urls",
	];
	const modes = ["tier", "pixels", "preset", "resolution"] as const;
	const ratios = [undefined, "1:1", "16:9", "21:9"] as const;
	let checked = 0;
	for (const operation of ["generate", "edit"] as const)
		for (const sizeMode of modes)
			for (const resolution of ["1K", "1.5K", "2K", "3K"] as const)
				for (const toapisRatio of ratios) {
					const draft = createSeedreamDraft("toapis", operation);
					draft.prompt = prompt;
					if (operation === "edit") draft.references = [remoteReference()];
					Object.assign(draft.options, { sizeMode, resolution, toapisRatio });
					const result = validateSeedreamDraft(draft, ["toapis"]);
					if (!result.ok) continue;
					const { body } = buildSeedreamRequest(result.input, () => remoteUrl);
					for (const key of Object.keys(body)) expect(allowed).toContain(key);
					expect("size" in body ? body.size : undefined).not.toBe("auto");
					checked++;
				}
	expect(checked).toBeGreaterThan(20);
});
