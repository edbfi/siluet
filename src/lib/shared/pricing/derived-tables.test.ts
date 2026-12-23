// Every derived table row quotes, from the request body it builds, what Poyo.ai's pinned billing
// block computes, at every combination the composer offers. The oracle reads the billing blocks of
// the pinned catalog and nothing of the collector's forms; it holds its own copy only of the three
// mappings no billing block states, each with the page line it is copied from.
import { describe, expect, test } from "bun:test";
import bundledFeed from "../../../../pricing/v1/poyo.json";
import bundledBasis from "../../../../pricing/v1/poyo-basis.json";
import pinned from "../../../../scripts/media-catalog/sources/poyo-51e1b35.json";
import derivedFixture from "../../../../tests/fixtures/poyo-derived-rates.json";
import { videoQueueRows } from "../../server/providers/poyo/video-queue";
import { createDerivedDraft, validateDerivedDraft } from "../image-studio/derived";
import { slotPlaceholder } from "../image-studio/file-edit";
import { buildPoyoDerivedTemplate } from "../image-studio/poyo-derived";
import { poyoQueueRows as queueRows } from "../media-catalog/image-queue";
import type { QueueField, QueueRow } from "../media-catalog/queue-row";
import {
	buildDerivedVideoBody,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../video-studio/derived-video";
import { estimateDerivedPrice } from "./derived-estimate";
import { pricingMaxAgeMs } from "./feed";
import type { PricingFeeds } from "./feeds";
import { decodePoyoBasis } from "./poyo-basis";
import { decodePoyoPricingFeed, type PoyoPricingFeed, type PriceTable } from "./poyo-feed";

type Input = Readonly<Record<string, unknown>>;
const billing = (model: string): unknown =>
	pinned.entries.find(({ model_id }) => model_id === model)?.billing;
/** The value at a path of keys in a billing block, or undefined. */
const at = (node: unknown, ...keys: unknown[]): unknown =>
	keys.reduce<unknown>(
		(value, key) =>
			value && typeof value === "object"
				? (value as Record<string, unknown>)[String(key)]
				: undefined,
		node,
	);

// https://poyo.ai/models/veo-3-1-official/llms.txt at SHA-256 34386c90…ca04, read 2026-12-05:
// "- 720p - 1080p - no audio: 10 credits ($0.050) per second"
// "- 4K - no audio: 30 credits ($0.150) per second"
const veoGroup: Readonly<Record<string, string>> = {
	"720p": "standard",
	"1080p": "standard",
	"4k": "4k",
};
// https://poyo.ai/models/happy-horse/llms.txt at SHA-256 3d1614c4…d9e14, read 2026-12-05:
// "- 720p: 16 credits ($0.080) per second"
// "- 720p - video edit: 32 credits ($0.160) per second"
const happyHorseMode = "generate";
// https://poyo.ai/models/wan-2-5/llms.txt at SHA-256 5c580624…d42d, read 2026-12-05:
// "- 480p or 832x480 - 5s: 30 credits ($0.150) per video": `size` is the `aspect_ratio` preset.
const wanSize = (input: Input) => input.aspect_ratio;

/** A decimal times a whole count, exactly, as text with no trailing zeros. */
function times(rate: unknown, count: unknown = 1): string | undefined {
	if (typeof rate !== "number" || typeof count !== "number") return;
	const [whole, fraction = ""] = String(rate).split(".");
	const units = BigInt(whole + fraction) * BigInt(count);
	const digits = units.toString().padStart(fraction.length + 1, "0");
	const head = digits.slice(0, digits.length - fraction.length);
	const tail = digits.slice(digits.length - fraction.length).replace(/0+$/, "");
	return tail ? `${head}.${tail}` : head;
}

const perSecondByResolution = [
	"h3-max-turbo",
	"happy-horse-1.1",
	"wan2.7-text-to-video",
	"wan3.0-text-to-video",
	"wan3.0-prime-text-to-video",
	"flux-3/text-to-video",
	"flux-3-max/text-to-video",
	"ltx-2.5-fast",
	"ltx-2.5-pro",
	"gemini-omni-1.2-flash",
	"grok-imagine-video-1.5",
];
const withoutVideo = [
	"seedance-2",
	"seedance-2-fast",
	"seedance-2-mini",
	"seedance-2.5",
	"seedance-2.5-flash",
	"kling-4.0-flash",
];

/** What the pinned billing block charges for this text request, or undefined where it has no cell. */
function oracle(model: string, input: Input): string | undefined {
	const b = billing(model);
	const resolution = input.resolution as string;
	const duration = input.duration as number;
	// A text request sends no input video and no references.
	for (const field of ["video_url", "video_urls", "reference_video_urls", "image_urls"])
		if (Object.hasOwn(input, field)) return;
	if (perSecondByResolution.includes(model)) {
		const rates =
			at(b, "resolution_credits") ??
			at(b, "resolution_credit_rates") ??
			at(b, "resolution_credits_per_second");
		return times(at(rates, resolution), duration);
	}
	if (withoutVideo.includes(model))
		return times(at(b, "credit_rules", resolution, "without_video"), duration);
	switch (model) {
		case "happy-horse":
			return times(at(b, "price_table", happyHorseMode, resolution), duration);
		case "veo3.1-fast-official":
		case "veo3.1-quality-official":
			return times(at(b, "price_table", veoGroup[resolution], input.sound), duration);
		case "veo3.1-lite-official":
			return times(at(b, "price_table", resolution, input.sound), duration);
		case "pixverse-v6-max": {
			// "false is silent, true is native audio"
			const audio = input.audio === true ? "audio" : input.audio === false ? "silent" : "";
			return times(at(b, "audio_resolution_credits_per_second", resolution, audio), duration);
		}
		case "veo3.1-lite":
			return times(at(b, "resolution_credits", resolution));
		case "runway-gen-4.5":
			return times(at(b, "duration_credits", duration));
		case "seedance-1.0-pro":
		case "wan2.6-text-to-video":
			return times(at(b, "price_table", resolution, duration));
		case "wan2.5-text-to-video":
			return times(at(b, "price_table", wanSize(input), duration));
		case "omni-flash":
		case "gemini-omni-1.1-flash": {
			// has_video_input is false; "4k for 4K output; standard for … 720p or 1080p".
			const standard =
				String(at(b, "parameters", "resolution_group")).split("standard for ")[1] ?? "";
			const group = resolution === "4k" ? "4k" : standard.includes(resolution) ? "standard" : "";
			return times(at(b, "price_table", "false", group, duration));
		}
		case "recraft-v4.1":
		case "recraft-v4.1-flash":
		case "recraft-v4.1-pro":
			return times(at(b, "credits"));
		case "gpt-image-2.5-fixed":
			// One output image; references are not charged, and a text request sends none.
			return times(at(b, "price_table", resolution), at(b, "output_images"));
		case "kling-4.0-image":
		case "grok-imagine-image-quality":
			return times(at(b, "resolution_credits", resolution), input.n);
		case "grok-imagine-image-2.0":
			return times(at(b, "price_table", resolution, input.quality), input.n);
		case "ideogram-v4.5":
			return times(at(b, "quality_credits", input.quality), input.n);
	}
	throw new Error(`The oracle has no rule for ${model}.`);
}

const feed = decodePoyoPricingFeed(derivedFixture) as PoyoPricingFeed;
const now = Date.parse(feed.confirmedAt) + 1000;
const feedsFor = (row: Pick<QueueRow, "rateKey" | "basis">): PricingFeeds => ({
	poyo: feed,
	poyoBasis: {
		revision: feed.revision,
		feedSha256: "0".repeat(64),
		digests: row.rateKey ? { [row.rateKey]: row.basis } : {},
	},
});

/** Every value of each field the composer offers, crossed: the drafts to try. */
function combinations(fields: readonly QueueField[]): Record<string, unknown>[] {
	let drafts: Record<string, unknown>[] = [{}];
	for (const field of fields) {
		if (field.optional) continue;
		const values =
			field.kind === "boolean"
				? [false, true]
				: field.kind === "integer"
					? Array.from(
							{ length: (field.max as number) - (field.min as number) + 1 },
							(_, index) => (field.min as number) + index,
						)
					: field.kind === "enum"
						? [...(field.values ?? [])]
						: [];
		if (!values.length) continue;
		drafts = drafts.flatMap((draft) => values.map((value) => ({ ...draft, [field.wire]: value })));
	}
	return drafts;
}

// The 40 derived rates the fixture holds, read off the pinned billing blocks.
const tableModels = Object.keys(derivedFixture.rates).filter(
	(key) => key !== "z-image" && key !== "seedream-5.5",
);

test("every queued derived table or form row quotes the pinned billing at each offered combination", () => {
	let checked = 0;
	const seen = new Set<string>();
	for (const row of videoQueueRows) {
		if (!row.rateKey || !tableModels.includes(row.rateKey)) continue;
		const start = createDerivedVideoDraft(row, "A".repeat(row.prompt.min));
		let offered = 0;
		for (const options of combinations(row.fields)) {
			const validated = validateDerivedVideoDraft(row, {
				...start,
				options: { ...start.options, ...options },
			});
			if (!validated.ok) continue;
			offered++;
			const { input } = buildDerivedVideoBody(row, validated.draft);
			const expected = oracle(row.key.model, input);
			const quote = estimateDerivedPrice(feedsFor(row), row, input, now);
			expect([row.key.model, input, quote]).toMatchObject([
				row.key.model,
				input,
				expected === undefined
					? { status: "unknown", reason: "unsupported-input" }
					: { status: "known", perRequest: expected },
			]);
			checked++;
		}
		expect([row.key.model, offered > 0]).toEqual([row.key.model, true]);
		seen.add(row.key.model);
	}
	for (const row of queueRows) {
		if (row.key.operation !== "text-to-image" || !row.rateKey || !tableModels.includes(row.rateKey))
			continue;
		const start = createDerivedDraft(row, "A".repeat(row.prompt.min));
		for (const options of combinations(row.fields)) {
			const validated = validateDerivedDraft(row, {
				...start,
				options: { ...start.options, ...options },
			});
			if (!validated.ok) continue;
			const { input } = buildPoyoDerivedTemplate(row, validated.draft).body;
			const expected = oracle(row.key.model, input);
			const quote = estimateDerivedPrice(feedsFor(row), row, input, now);
			expect([row.key.model, input, quote]).toMatchObject([
				row.key.model,
				input,
				expected === undefined
					? { status: "unknown", reason: "unsupported-input" }
					: { status: "known", perRequest: expected },
			]);
			checked++;
		}
		seen.add(row.key.model);
	}
	expect(checked).toBeGreaterThan(1000);
	// Every queued row whose rate the fixture holds was checked.
	const queued = [...videoQueueRows, ...queueRows].flatMap(({ rateKey }) =>
		rateKey && tableModels.includes(rateKey) ? [rateKey] : [],
	);
	expect([...seen].sort()).toEqual([...new Set(queued)].sort());
});

const videoRow = (model: string) => {
	const row = videoQueueRows.find(({ key }) => key.model === model);
	if (!row) throw new Error(`${model} is not a queued video row.`);
	return row;
};
const quoteOf = (
	row: Parameters<typeof estimateDerivedPrice>[1],
	input: Input,
	from = feedsFor(row),
) => estimateDerivedPrice(from, row, input, now);

test.each<[string, Input, string]>([
	["gemini-omni-1.2-flash", { resolution: "360p", duration: 15 }, "81.9"],
	["wan3.0-prime-text-to-video", { resolution: "480p", duration: 30 }, "408"],
	["veo3.1-lite", { resolution: "720p", duration: 8 }, "20"],
	["seedance-2", { resolution: "480p", duration: 5 }, "100"],
	// Booleans, integers, case and the `*` normalisation reach the table's keys.
	["pixverse-v6-max", { audio: true, resolution: "720P", duration: 5 }, "60"],
	["wan2.5-text-to-video", { aspect_ratio: "832*480", duration: 10 }, "60"],
])("%s quotes exact decimals from the body: %o = %s", (model, input, credits) => {
	expect(quoteOf(videoRow(model), input)).toMatchObject({ status: "known", perRequest: credits });
});

// G7 holds veo3.1-lite-official for its WebM example output; this runs again once it queues.
test.skipIf(!videoQueueRows.some(({ key }) => key.model === "veo3.1-lite-official"))(
	"veo3.1-lite-official quotes 76.8 for 8 s at 1080p with sound",
	() => {
		const row = videoRow("veo3.1-lite-official");
		const input = { resolution: "1080p", sound: true, duration: 8 };
		expect(quoteOf(row, input)).toMatchObject({ status: "known", perRequest: "76.8" });
	},
);

test("a row's fixed value reaches the quote: the draft lacks it, the built body sends it", () => {
	const row = videoRow("seedance-2");
	const fixed = {
		...row,
		fields: row.fields.filter(({ wire }) => wire !== "resolution"),
		fixed: { ...row.fixed, resolution: "720p" },
	};
	const draft = { ...createDerivedVideoDraft(fixed, "A lighthouse"), options: { duration: 5 } };
	expect(draft.options).not.toHaveProperty("resolution");
	const { input } = buildDerivedVideoBody(fixed, draft);
	expect(input.resolution).toBe("720p");
	expect(quoteOf(fixed, input)).toMatchObject({ status: "known", perRequest: "200" });
	expect(quoteOf(fixed, draft.options)).toMatchObject({
		status: "unknown",
		reason: "unsupported-input",
	});
});

describe("an unknown quote, with its reason", () => {
	const row = videoRow("seedance-2");
	const input = { resolution: "480p", duration: 5 };
	const reason = (value: ReturnType<typeof estimateDerivedPrice>) =>
		value.status === "unknown" ? value.reason : value.perRequest;

	test("a stale or foreign basis, a feed without the rate and an expired feed", () => {
		const feeds = feedsFor(row);
		const basis = feeds.poyoBasis as NonNullable<PricingFeeds["poyoBasis"]>;
		const stale = {
			...feeds,
			poyoBasis: { ...basis, digests: { [row.rateKey as string]: "1".repeat(64) } },
		};
		const foreign = { ...feeds, poyoBasis: { ...basis, revision: "a".repeat(40) } };
		const poyo = feeds.poyo as PoyoPricingFeed;
		const without = {
			...feeds,
			poyo: {
				...poyo,
				rates: { "z-image": poyo.rates["z-image"], "seedream-5.5": poyo.rates["seedream-5.5"] },
			},
		};
		expect(reason(quoteOf(row, input, stale))).toBe("rate-unavailable");
		expect(reason(quoteOf(row, input, foreign))).toBe("rate-unavailable");
		expect(reason(quoteOf(row, input, without))).toBe("rate-unavailable");
		const expired = Date.parse(feed.confirmedAt) + pricingMaxAgeMs;
		expect(reason(estimateDerivedPrice(feeds, row, input, expired))).toBe("expired-feed");
	});

	test("a price binding that disagrees with the rate", () => {
		const recraft = queueRows.find(({ rateKey }) => rateKey === "recraft-v4.1") as QueueRow;
		const cases: [Parameters<typeof estimateDerivedPrice>[1], string][] = [
			// A depth mismatch: two bound fields on a one-level table.
			[
				{ ...row, price: { dims: ["resolution", "duration"], seconds: "duration" } },
				"rate-unavailable",
			],
			// A table rate with no binding, a per-second table bound per request, and a shipped
			// kind with a binding.
			[{ ...row, price: undefined }, "rate-unavailable"],
			[{ ...row, price: { dims: ["resolution"] } }, "rate-unavailable"],
			[{ ...recraft, price: { dims: ["size"] } }, "rate-unavailable"],
		];
		for (const [bound, expected] of cases)
			expect(reason(quoteOf(bound, { ...input, size: "1:1" }, feedsFor(bound)))).toBe(expected);
		const veo = videoRow("veo3.1-lite");
		expect(
			reason(quoteOf({ ...veo, price: { dims: ["resolution"], seconds: "duration" } }, input)),
		).toBe("rate-unavailable");
	});

	test.each<[string, Input]>([
		["a non-scalar value", { resolution: { value: "480p" }, duration: 5 }],
		["an array value", { resolution: ["480p"], duration: 5 }],
		["NaN", { resolution: Number.NaN, duration: 5 }],
		["a missing bound field", { duration: 5 }],
		["an unpublished cell", { resolution: "8k", duration: 5 }],
		["fractional seconds", { resolution: "480p", duration: 4.5 }],
		["zero seconds", { resolution: "480p", duration: 0 }],
		["negative seconds", { resolution: "480p", duration: -5 }],
		["unsafe seconds", { resolution: "480p", duration: 2 ** 60 }],
		["seconds as text", { resolution: "480p", duration: "5" }],
		["missing seconds", { resolution: "480p" }],
	])("%s is unsupported input", (_, value) => {
		expect(reason(quoteOf(row, value))).toBe("unsupported-input");
	});
});

const bundled = {
	poyo: decodePoyoPricingFeed(bundledFeed) as PoyoPricingFeed,
	poyoBasis: decodePoyoBasis(bundledBasis),
};
const atBundle = Date.parse(bundled.poyo.confirmedAt) + 1000;

function checkVideoRateBinding(
	row: QueueRow,
	input: Input,
	rateKey: string,
	table: PriceTable,
	kind: "per-second-table" | "per-request-table" = "per-second-table",
) {
	for (const target of [
		...Object.keys(bundled.poyo.rates)
			.filter((key) => key !== rateKey && key.split(":")[0] === row.key.model)
			.map((rateKey) => ({ ...row, rateKey })),
		{ ...row, key: { ...row.key, model: "another-model" } },
		{ ...row, key: { ...row.key, route: undefined } },
		{ ...row, key: { ...row.key, provider: "toapis" as const } },
		{ ...row, key: { ...row.key, operation: "video-reference-to-video" as const } },
		{ ...row, price: { dims: ["resolution"], seconds: "other" } },
		{ ...row, price: { dims: ["prompt"], seconds: "duration" } },
		{ ...row, price: { dims: ["resolution"], seconds: "duration", count: {} } },
		{ ...row, basis: "0".repeat(64) },
	])
		expect(estimateDerivedPrice(bundled, target, input, atBundle).status).toBe("unknown");
	for (const rate of [
		{ kind: kind === "per-second-table" ? "per-request-table" : "per-second-table", table },
		...Object.keys(table).map((key) => ({
			kind,
			table: { ...table, [key]: "14.5" },
		})),
		{ kind, table: { ...table, "4k": "10" } },
	]) {
		const poyo = decodePoyoPricingFeed({
			...bundledFeed,
			rates: { ...bundledFeed.rates, [rateKey]: rate },
		});
		expect(poyo).toBeDefined();
		expect(estimateDerivedPrice({ ...bundled, poyo }, row, input, atBundle).status).toBe("unknown");
	}
	expect(quoteOf(row, input)).toMatchObject({ status: "unknown", reason: "rate-unavailable" });
	expect(estimateDerivedPrice({ poyo: bundled.poyo }, row, input, atBundle)).toMatchObject({
		status: "unknown",
		reason: "rate-unavailable",
	});
	expect(
		estimateDerivedPrice(
			bundled,
			row,
			input,
			Date.parse(bundled.poyo.confirmedAt) + pricingMaxAgeMs,
		),
	).toMatchObject({ status: "unknown", reason: "expired-feed" });
}

test.each(["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"])(
	"Kling 4.5 Preview prices only direct %s requests at eligible tiers",
	(operation) => {
		const model = "kling-4.5-preview";
		const row = videoQueueRows.find(
			({ key }) => key.model === model && key.operation === operation,
		);
		if (!row) throw new Error(operation);
		const text = operation === "text-to-video";
		const pair = operation === "first-and-last-frame-to-video";
		const rateKey = text ? model : `${model}:${operation}`;
		expect(row.rateKey).toBe(rateKey);
		const start = "https://media.example.com/start.png";
		const end = "https://media.example.com/end.jpg";
		const input = {
			duration: 10,
			resolution: "480p",
			...(text
				? { aspect_ratio: "16:9", prompt: "A lighthouse" }
				: { image_urls: pair ? [start, end] : [start] }),
		};
		const quote = (overrides: Input) =>
			estimateDerivedPrice(bundled, row, { ...input, ...overrides }, atBundle);
		for (let duration = 3; duration <= 45; duration++) {
			expect(quote({ duration })).toMatchObject({
				status: "known",
				unit: "poyo_credit",
				perRequest: times(8.8, duration),
			});
			if (text)
				expect(quote({ duration, resolution: "1080p" })).toMatchObject({
					status: "known",
					unit: "poyo_credit",
					perRequest: times(35.4, duration),
				});
		}
		expect(quote({ prompt: "🌊".repeat(52_000) })).toMatchObject({
			status: "known",
			perRequest: "88",
		});
		if (text) {
			expect(quote({ aspect_ratio: "21:9" }).status).toBe("known");
			expect(quote({ prompt: "" }).status).toBe("unknown");
		} else {
			expect(quote({ image_urls: [] }).status).toBe("unknown");
		}
		expect(estimateDerivedPrice(bundled, row, { draft_task_id: "parent" }, atBundle).status).toBe(
			"unknown",
		);
		for (const bad of [
			{ draft_task_id: "parent" },
			{ draft_task_id: undefined },
			{ image_urls: pair ? [start] : [start, end] },
			{ image_urls: pair ? [start, ""] : [""] },
			{ image_urls: pair ? [start, `${end}?s=\udc00`] : [`${start}?s=\ud800`] },
			{ reference_video_urls: [] },
			{ reference_image_urls: [start] },
			{ generate_audio: true },
			{ disable_nsfw: false },
			{ mode: "draft" },
			{ n: 1 },
			{ aspect_ratio: text ? "auto" : "16:9" },
			text ? { resolution: "1080p", aspect_ratio: "21:9" } : { resolution: "1080p" },
			{ resolution: "720p" },
			...[undefined, 2, 46, 3.5, "10", Number.NaN, 2 ** 60].map((duration) => ({ duration })),
			...["🌊".repeat(52_001), "a\ud800", "\udc00a"].map((prompt) => ({ prompt })),
		])
			expect(quote(bad).status).toBe("unknown");
		checkVideoRateBinding(row, input, rateKey, { "480p": "8.8", "1080p": "35.4" });
	},
);

test.each(["text-to-video", "first-frame-to-video", "reference-to-video"])(
	"PixVerse V7 prices only eligible %s inputs, with or without sound",
	(operation) => {
		const model = "pixverse-v7";
		const row = videoQueueRows.find(
			({ key }) => key.model === model && key.operation === operation,
		);
		if (!row) throw new Error(operation);
		const start = operation === "first-frame-to-video";
		const references = operation === "reference-to-video";
		const rateKey = operation === "text-to-video" ? model : `${model}:${operation}`;
		expect(row.rateKey).toBe(rateKey);
		const image = "https://media.example.com/image.png";
		const input = {
			duration: 5,
			resolution: "720p",
			generate_audio: false,
			...(start ? { image_urls: [image] } : { aspect_ratio: "16:9", prompt: "A lighthouse" }),
			...(references && {
				prompt: "@image2 and @image1 at dusk",
				reference_image_urls: [image, image],
			}),
		};
		const quote = (overrides: Input) =>
			estimateDerivedPrice(bundled, row, { ...input, ...overrides }, atBundle);
		for (const [resolution, rate] of Object.entries({
			"480p": 5.76,
			"720p": 11.36,
			"1080p": 22.72,
		})) {
			if (start && resolution === "1080p") continue;
			for (const generate_audio of [true, false]) {
				for (let duration = 3; duration <= 60; duration++) {
					const perRequest = times(rate, duration);
					expect(quote({ resolution, duration, generate_audio })).toMatchObject({
						status: "known",
						unit: "poyo_credit",
						perRequest,
						batch: perRequest,
					});
				}
			}
		}
		for (const bad of [
			{ reference_video_urls: [image] },
			{ reference_video_urls: [] },
			{ video_url: "" },
			{ reference_audio_urls: [] },
			{ draft_task_id: "another" },
			{ image_urls: start ? [image, image] : [] },
			{ reference_image_urls: [] },
			...(references ? [{ prompt: "@image1 only" }] : []),
			{ generate_audio: "false" },
			{ generate_audio: undefined },
			{ aspect_ratio: start ? "16:9" : "auto" },
			start ? { resolution: "1080p" } : { resolution: "1080p", aspect_ratio: "21:9" },
			{ resolution: "2k" },
			...[undefined, 2, 61, 5.5, "5", Number.NaN, 2 ** 60].map((duration) => ({ duration })),
		])
			expect(quote(bad).status).toBe("unknown");
		checkVideoRateBinding(row, input, rateKey, {
			"480p": "5.76",
			"720p": "11.36",
			"1080p": "22.72",
			"2k": "42.72",
		});
	},
);

test.each(["text-to-video", "first-frame-to-video", "reference-to-video"])(
	"Muse Video 2 prices only its own 720p %s requests",
	(operation) => {
		const model = "muse-video-2";
		const row = videoQueueRows.find(
			({ key }) => key.model === model && key.operation === operation,
		);
		if (!row) throw new Error(operation);
		const start = operation === "first-frame-to-video";
		const references = operation === "reference-to-video";
		const rateKey = operation === "text-to-video" ? model : `${model}:${operation}`;
		expect(row.rateKey).toBe(rateKey);
		const image = "https://media.example.com/image.png";
		const input: Input = {
			prompt: "A lighthouse",
			resolution: "720p",
			duration: 5,
			...(start ? { image_urls: [image] } : { aspect_ratio: "16:9" }),
			...(references && { reference_image_urls: [image, image] }),
		};
		const quote = (overrides: Input) =>
			estimateDerivedPrice(bundled, row, { ...input, ...overrides }, atBundle);
		for (let duration = 4; duration <= 30; duration++) {
			const perRequest = times(14.4, duration);
			expect(quote({ duration })).toMatchObject({
				status: "known",
				unit: "poyo_credit",
				perRequest,
				batch: perRequest,
			});
		}
		if (start) {
			for (const aspect_ratio of ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"])
				expect(quote({ aspect_ratio })).toMatchObject({ status: "known", perRequest: "72" });
			expect(
				quote({ image_urls: ["https://upload-placeholder.example.org/reference#1"] }),
			).toMatchObject({ status: "known", perRequest: "72" });
			expect(quote({ image_urls: ["https://media.example.com/\ud800"] }).status).toBe("unknown");
		} else {
			const { aspect_ratio: _ratio, ...withoutRatio } = input;
			expect(estimateDerivedPrice(bundled, row, withoutRatio, atBundle).status).toBe("unknown");
		}
		for (const bad of [
			...[undefined, null, "auto", "adaptive", "3:2"].map((aspect_ratio) => ({ aspect_ratio })),
			...[undefined, 3, 31, 5.5, "5", Number.NaN, 2 ** 60].map((duration) => ({ duration })),
			{ resolution: "1080p" },
			{ resolution: undefined },
			{ video_url: "" },
			{ reference_video_urls: [] },
			{ reference_audio_urls: [] },
			{ enable_safety_checker: true },
			{ image_urls: start ? undefined : [image] },
			{ image_urls: [] },
			{ image_urls: [null] },
			{ image_urls: ["file:///image.png"] },
			{ image_urls: [` ${image}`] },
			{ image_urls: [image, image] },
			{ reference_image_urls: references ? undefined : [image] },
			{ reference_image_urls: [] },
			{ reference_image_urls: [null] },
			{ reference_image_urls: Array(11).fill(image) },
		])
			expect(quote(bad).status).toBe("unknown");
		checkVideoRateBinding(row, { ...input, prompt: "720p" }, rateKey, { "720p": "14.4" });
	},
);

test("Seedance 2.6 quotes only Standard 720p text at the requested duration, with or without audio", () => {
	const model = "seedance-2.6";
	const row = videoRow(model);
	const draft = createDerivedVideoDraft(row, "A lighthouse at dusk");
	const { input } = buildDerivedVideoBody(row, draft);
	expect(input).toMatchObject({ duration: 4, resolution: "720p", generate_audio: true });
	const quote = (changes: Input) =>
		estimateDerivedPrice(bundled, row, { ...input, ...changes }, atBundle);
	expect(quote({})).toMatchObject({ status: "known", perRequest: "202.4" });
	expect(quote({ duration: 30, generate_audio: false, aspect_ratio: "21:9" })).toMatchObject({
		status: "known",
		perRequest: "1518",
	});
	for (const bad of [
		{ resolution: "1080p" },
		{ resolution: "4k" },
		{ duration: 3 },
		{ duration: 31 },
		{ duration: 4.5 },
		{ prompt: "" },
		{ prompt: "é".repeat(2001) },
		{ aspect_ratio: "3:2" },
		{ generate_audio: "false" },
		{ image_urls: [] },
		{ reference_image_urls: [] },
		{ reference_video_urls: ["https://example.com/clip.mp4"] },
		{ reference_audio_urls: [] },
		{ enable_safety_checker: false },
	])
		expect(quote(bad).status).toBe("unknown");
	checkVideoRateBinding(row, input, model, { "720p": "50.6", "1080p": "124.5", "4k": "202.2" });
});

test("G16's video and frame defaults quote from the bundled feed", () => {
	const credits = (model: string, operation = "text-to-video") => {
		const row = videoQueueRows.find(
			({ key }) => key.model === model && key.operation === operation,
		);
		if (!row) throw new Error(`${model} ${operation} is not queued.`);
		const frames = row.frames?.map((_, index) => `https://media.example.com/${index}.png`);
		const draft = createDerivedVideoDraft(row, "A lighthouse at dusk", frames);
		const quote = estimateDerivedPrice(
			bundled,
			row,
			buildDerivedVideoBody(row, draft).input,
			atBundle,
		);
		return quote.status === "unknown" ? quote.status : quote.perRequest;
	};
	expect(credits("seedance-2")).toBe("360");
	expect(credits("pixverse-v6-max")).toBe("88");
	expect(credits("wan2.5-text-to-video")).toBe("90");
	expect(credits("veo3.1-lite")).toBe("20");
	// The bundle at 30fb3ca carries G8's frame rates.
	expect(credits("seedance-2", "first-frame-to-video")).toBe("160");
	expect(credits("seedance-2", "first-and-last-frame-to-video")).toBe("360");
	expect(credits("gemini-omni-1.2-flash", "first-frame-to-video")).toBe("196.64");
	expect(credits("pixverse-v6-max", "first-frame-to-video")).toBe("44");
	expect(credits("muse-video-2", "first-frame-to-video")).toBe("72");
});

test("Hailuo 2.3 text quotes the three documented choices with either optimizer setting", () => {
	const model = "hailuo-2.3";
	const row = videoQueueRows.find(
		({ key }) => key.model === model && key.operation === "text-to-video",
	);
	if (!row) throw new Error(model);
	const prompt = "On a misty morning";
	for (const [resolution, duration, perRequest] of [
		["768p", 6, "35"],
		["768p", 10, "70"],
		["1080p", 6, "60"],
	] as const) {
		for (const prompt_optimizer of [false, true]) {
			const options = { resolution, duration, prompt_optimizer };
			const checked = validateDerivedVideoDraft(row, {
				...createDerivedVideoDraft(row, ` ${prompt} `),
				options,
			});
			if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
			const input = {
				prompt,
				resolution,
				duration,
				prompt_optimizer,
				enable_safety_checker: false,
			};
			expect(buildDerivedVideoBody(row, checked.draft)).toEqual({ model, input });
			expect(estimateDerivedPrice(bundled, row, input, atBundle)).toMatchObject({
				status: "known",
				perRequest,
			});
		}
	}
	const input = {
		prompt,
		resolution: "1080p",
		duration: 6,
		prompt_optimizer: true,
		enable_safety_checker: false,
	};
	const poyo = decodePoyoPricingFeed({
		...bundledFeed,
		rates: {
			...bundledFeed.rates,
			[model]: {
				kind: "per-request-table",
				table: { "768p": { "6": "35", "10": "70" }, "1080p": { "6": "60", "10": "90" } },
			},
		},
	});
	if (!poyo) throw new Error("Missing broadened feed");
	for (const bad of [
		{ duration: 10 },
		{ duration: "6" },
		{ resolution: "1080P" },
		{ aspect_ratio: "16:9" },
		{ start_image_url: "https://example.com/image.jpg" },
		{ prompt_optimizer: undefined },
		{ enable_safety_checker: true },
		{ prompt: "\ud800" },
		{ prompt: " ".repeat(2) },
		{ prompt: "a".repeat(5001) },
	]) {
		expect(
			estimateDerivedPrice({ ...bundled, poyo }, row, { ...input, ...bad }, atBundle),
		).toMatchObject({ status: "unknown", reason: "unsupported-input" });
	}
});

test("Hailuo 2.3 quotes only the scalar start at 768p on its own reviewed table", () => {
	const model = "hailuo-2.3";
	const rateKey = `${model}:first-frame-to-video`;
	const row = videoQueueRows.find((r) => r.rateKey === rateKey);
	if (!row) throw new Error(rateKey);
	const start = "https://example.com/start.png?q=1#view";
	const input = {
		prompt: "Move",
		duration: 6,
		prompt_optimizer: false,
		resolution: "768p",
		start_image_url: start,
		enable_safety_checker: false,
	};
	for (const [duration, perRequest] of [
		[6, "35"],
		[10, "70"],
	] as const) {
		for (const prompt_optimizer of [false, true]) {
			for (const start_image_url of [start, slotPlaceholder(1)]) {
				const request = { ...input, duration, prompt_optimizer, start_image_url };
				expect(estimateDerivedPrice(bundled, row, request, atBundle)).toMatchObject({
					status: "known",
					perRequest,
					batch: perRequest,
				});
			}
		}
	}
	for (const bad of [
		{ resolution: "1080p" },
		{ resolution: "1080p", duration: 10 },
		{ duration: "6" },
		{ duration: 8 },
		{ prompt: "\ud800" },
		{ prompt: "a".repeat(5001) },
		{ prompt_optimizer: "false" },
		{ enable_safety_checker: true },
		{ start_image_url: undefined },
		{ start_image_url: [start] },
		{ start_image_url: slotPlaceholder(2) },
		{ start_image_url: "file:///image.png" },
		{ start_image_url: `${start}\ud800` },
		{ end_image_url: start },
		{ image_urls: [start] },
		{ aspect_ratio: "16:9" },
		{ callback_url: start },
	])
		expect(estimateDerivedPrice(bundled, row, { ...input, ...bad }, atBundle)).toMatchObject({
			status: "unknown",
			reason: "unsupported-input",
		});
	for (const bad of [
		{ frames: undefined },
		{ frames: row.frames?.map((frame) => ({ ...frame, index: 0 })) },
		{ frames: row.frames?.map((frame) => ({ ...frame, wire: "image_urls" })) },
		{ frames: row.frames?.map((frame) => ({ ...frame, role: "end" as const })) },
		{ price: { dims: ["duration", "resolution"] } },
	])
		expect(estimateDerivedPrice(bundled, { ...row, ...bad }, input, atBundle)).toMatchObject({
			status: "unknown",
			reason: "rate-unavailable",
		});
	const table = { "768p": { "6": "35", "10": "70" }, "1080p": { "6": "60" } };
	checkVideoRateBinding(row, input, rateKey, table, "per-request-table");
	for (const changed of [
		{ ...table, "768p": { "6": "36", "10": "70" } },
		{ ...table, "1080p": { "6": "61" } },
	]) {
		const poyo = decodePoyoPricingFeed({
			...bundledFeed,
			rates: { ...bundledFeed.rates, [rateKey]: { kind: "per-request-table", table: changed } },
		});
		expect(poyo).toBeDefined();
		expect(estimateDerivedPrice({ ...bundled, poyo }, row, input, atBundle).status).toBe("unknown");
	}
	const bare = {
		poyo: { ...bundled.poyo, rates: { [model]: bundled.poyo.rates[model] } },
		poyoBasis: { ...bundledBasis, digests: { [model]: row.basis } },
	};
	expect(estimateDerivedPrice(bare, row, input, atBundle).status).toBe("unknown");
});

const klingFrames = [
	["kling-3.0/standard", "first-and-last-frame-to-video", 27, 39],
	["kling-o3/standard", "first-frame-to-video", 10, 13],
	["kling-o3/standard", "first-and-last-frame-to-video", 10, 13],
] as const;
test.each(klingFrames)("%s %s requires its own rate", (model, operation, silent, audio) => {
	const row = videoQueueRows.find(({ key }) => key.model === model && key.operation === operation);
	if (!row) throw new Error(`${model}:${operation}`);
	const single = operation === "first-frame-to-video";
	const start = "https://example.com/start.png";
	const pair = [start, "https://example.com/end.png"];
	const image_urls = single ? [start] : pair;
	const invalidUrl = "https://example.com/image.png\ud800";
	const input = {
		prompt: "Move",
		duration: 15,
		sound: false,
		multi_shots: false,
		enable_safety_checker: false,
		image_urls,
	};
	for (let duration = 3; duration <= 15; duration++) {
		for (const sound of [false, true]) {
			const quote = estimateDerivedPrice(bundled, row, { ...input, duration, sound }, atBundle);
			expect(quote).toMatchObject({
				status: "known",
				perRequest: times(sound ? audio : silent, duration),
			});
		}
	}
	checkVideoRateBinding(row, input, `${model}:${operation}`, {
		false: String(silent),
		true: String(audio),
	});
	if (single) {
		for (const frames of [
			row.frames?.map((frame) => ({ ...frame, index: 1 })),
			row.frames?.map((frame) => ({ ...frame, wire: "start_image_url" })),
		])
			expect(estimateDerivedPrice(bundled, { ...row, frames }, input, atBundle)).toMatchObject({
				status: "unknown",
				reason: "rate-unavailable",
			});
	}
	const text = videoQueueRows.find(
		({ key }) => key.model === model && key.operation === "text-to-video",
	);
	if (!text) throw new Error(model);
	expect(estimateDerivedPrice(bundled, text, input, atBundle).status).toBe("unknown");
	for (const bad of [
		{ fixed: { multi_shots: true } },
		{ price: { dims: ["sound"] } },
		{ key: { ...row.key, operation: "text-to-video" as const } },
	])
		expect(estimateDerivedPrice(bundled, { ...row, ...bad }, input, atBundle).status).toBe(
			"unknown",
		);
	for (const bad of [
		{ duration: 3.5 },
		{ sound: "true" },
		{ multi_shots: true },
		{ aspect_ratio: "1:1" },
		{ resolution: "720p" },
		{ kling_elements: [] },
		{ prompt: "\ud800" },
		{ image_urls: single ? pair : [start] },
		{ image_urls: single ? [invalidUrl] : [start, invalidUrl] },
	]) {
		expect(estimateDerivedPrice(bundled, row, { ...input, ...bad }, atBundle)).toMatchObject({
			status: "unknown",
			reason: "unsupported-input",
		});
	}
});

test("Kling 2.1 Standard prices a scalar start only at its reviewed per-request rates", () => {
	const model = "kling-2.1/standard";
	const rateKey = `${model}:first-frame-to-video`;
	const row = videoQueueRows.find((r) => r.rateKey === rateKey);
	if (!row) throw new Error(rateKey);
	const input = {
		prompt: "Move",
		duration: 5,
		start_image_url: slotPlaceholder(1),
		enable_safety_checker: false,
	};
	expect(estimateDerivedPrice(bundled, row, input, atBundle)).toMatchObject({
		status: "known",
		perRequest: "30",
	});
	const ten = { ...input, duration: 10, start_image_url: "https://example.com/start.png" };
	expect(estimateDerivedPrice(bundled, row, ten, atBundle)).toMatchObject({
		status: "known",
		perRequest: "60",
	});
	for (const bad of [
		{ duration: "5" },
		{ start_image_url: [slotPlaceholder(1)] },
		{ end_image_url: slotPlaceholder(2) },
	])
		expect(estimateDerivedPrice(bundled, row, { ...input, ...bad }, atBundle)).toMatchObject({
			status: "unknown",
			reason: "unsupported-input",
		});
	checkVideoRateBinding(row, input, rateKey, { "5": "30", "10": "60" }, "per-request-table");
	const bare = {
		poyo: { ...bundled.poyo, rates: { [model]: bundled.poyo.rates[rateKey] } },
		poyoBasis: { ...bundledBasis, digests: { [model]: row.basis } },
	};
	for (const target of [row, { ...row, rateKey: model }])
		expect(estimateDerivedPrice(bare, target, input, atBundle).status).toBe("unknown");
	for (const bad of [
		{ frames: undefined },
		{ frames: row.frames?.map((frame) => ({ ...frame, index: 0 })) },
		{ price: { dims: ["prompt"] } },
	])
		expect(estimateDerivedPrice(bundled, { ...row, ...bad }, input, atBundle)).toMatchObject({
			status: "unknown",
			reason: "rate-unavailable",
		});
});

test("Kling Turbo Standard requires the first-frame rate and one starting slot", () => {
	const model = "kling-3.0-turbo/standard";
	const rateKey = `${model}:first-frame-to-video`;
	const row = videoQueueRows.find((r) => r.rateKey === rateKey);
	if (!row) throw new Error(rateKey);
	const input = {
		prompt: "Move",
		duration: 5,
		enable_safety_checker: false,
		image_urls: [slotPlaceholder(1)],
	};
	expect(estimateDerivedPrice(bundled, row, input, atBundle)).toMatchObject({
		status: "known",
		perRequest: "85",
	});
	for (const bad of [
		{ rateKey: model },
		{ frames: undefined },
		{ frames: row.frames?.map((frame) => ({ ...frame, role: "end" as const })) },
		{ key: { ...row.key, operation: "text-to-video" as const } },
	])
		expect(estimateDerivedPrice(bundled, { ...row, ...bad }, input, atBundle).status).toBe(
			"unknown",
		);
	for (const bad of [
		{ image_urls: [] },
		{ image_urls: [slotPlaceholder(2)] },
		{ image_urls: [slotPlaceholder(1), slotPlaceholder(2)] },
		{ aspect_ratio: "1:1" },
		{ enable_safety_checker: true },
	])
		expect(estimateDerivedPrice(bundled, row, { ...input, ...bad }, atBundle)).toMatchObject({
			status: "unknown",
			reason: "unsupported-input",
		});
	const poyo = decodePoyoPricingFeed({
		...bundledFeed,
		rates: { ...bundledFeed.rates, [rateKey]: { kind: "per-second", credits: "22" } },
	});
	expect(poyo).toBeDefined();
	expect(estimateDerivedPrice({ ...bundled, poyo }, row, input, atBundle).status).toBe("unknown");
});

test("Runway reference mode requires its own current duration table and one public image", () => {
	const model = "runway-gen-4.5";
	const rateKey = `${model}:reference-to-video`;
	const row = videoQueueRows.find((r) => r.rateKey === rateKey);
	if (!row) throw new Error(rateKey);
	const input = {
		prompt: "Dawn",
		aspect_ratio: "16:9",
		duration: 5,
		image_urls: ["https://example.com/ref.png"],
		enable_safety_checker: false,
	};
	for (const aspect_ratio of ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"]) {
		for (const [duration, perRequest] of [
			[5, "75"],
			[10, "150"],
		] as const) {
			expect(
				estimateDerivedPrice(bundled, row, { ...input, aspect_ratio, duration }, atBundle),
			).toMatchObject({ status: "known", perRequest });
		}
	}
	const bare = {
		poyo: { ...bundled.poyo, rates: { [model]: bundled.poyo.rates[model] } },
		poyoBasis: { ...bundledBasis, digests: { [model]: row.basis } },
	};
	for (const target of [row, { ...row, rateKey: model }])
		expect(estimateDerivedPrice(bare, target, input, atBundle).status).toBe("unknown");
	checkVideoRateBinding(row, input, rateKey, { "5": "75", "10": "150" }, "per-request-table");
	for (const bad of [
		{ duration: "5" },
		{ image_urls: [] },
		{ image_urls: [slotPlaceholder(1)] },
		{ start_image_url: "https://example.com/start.png" },
		{ seed: 1.5 },
	])
		expect(estimateDerivedPrice(bundled, row, { ...input, ...bad }, atBundle).status).toBe(
			"unknown",
		);
});
