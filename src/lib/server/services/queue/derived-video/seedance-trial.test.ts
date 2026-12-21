import { expect, test } from "bun:test";
import { seedanceProTextEvidence } from "../../../../../../scripts/media-catalog/providers/poyo/seedance-pro-text";
import { parseDerivedVideoRequest } from "./request";
import { derivedVideoWording } from "./review";
import { derivedVideoRows, resolveQueueVideo } from "./rows";
import { resolveSeedanceTrial, seedanceTrialWording } from "./seedance-trial";
import { reviewWording } from "./wording";

const key = {
	provider: "poyo",
	model: "seedance-1.0-pro",
	route: "POST /api/generate/submit",
	operation: "text-to-video",
} as const;
const evidence = seedanceProTextEvidence();
if (!evidence) throw Error("Missing Seedance Pro text evidence");

function request(duration = 5, resolution = "1080p") {
	const live = parseDerivedVideoRequest({
		operationKey: key,
		draft: {
			model: key.model,
			operation: key.operation,
			prompt: "  Birds above the harbor  ",
			options: { resolution, duration },
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!live) throw Error("Invalid Seedance Pro text fixture");
	return live;
}

test("only the offline candidate resolves 1080p Pro text with the same Review and submit wire", () => {
	for (const duration of [5, 10]) {
		const live = request(duration);
		const original = structuredClone(live);
		const review = resolveSeedanceTrial(live, derivedVideoRows, evidence, "review");
		if (!review) throw Error("Missing Seedance Pro text trial");
		expect(resolveSeedanceTrial(live, derivedVideoRows, evidence, "submit")).toStrictEqual(review);
		expect(live).toStrictEqual(original);
		expect(review.trial).toMatchObject({
			version: 6,
			rowDigest: review.row.contract,
			settings: { duration, resolution: "1080p", enable_safety_checker: false },
		});
		expect(review.row.contract).toBe(
			"0b2fe43b94c9bde841f3c36b1bfdd84ef5c0536fc0fb9543ef9db11676f362ff",
		);
		expect(review.row.d4).toEqual({ d4: "open-absent" });
		expect(review.row.save?.seconds).toBe(10);
		expect(review.options).toStrictEqual(live.draft.options);
		expect(review.frames).toEqual([]);
		expect(review.references).toEqual([]);
		expect(review.inputUrls).toEqual([]);
		expect(review.input).toBe(review.body.input);
		expect(JSON.stringify(review.body)).toBe(
			JSON.stringify({
				model: "seedance-1.0-pro",
				input: {
					prompt: "Birds above the harbor",
					duration,
					resolution: "1080p",
					enable_safety_checker: false,
				},
			}),
		);
		expect(resolveQueueVideo(live, derivedVideoRows)).toBeNull();
	}
});

test("720p remains on its original contract for both durations", () => {
	for (const duration of [5, 10]) {
		const live = request(duration, "720p");
		expect(resolveSeedanceTrial(live, derivedVideoRows, evidence, "review")).toBeNull();
		expect(resolveQueueVideo(live, derivedVideoRows)?.row.contract).toBe(
			"d1a2e15ec54125b57862c70232b25f165ac80cac6ebc26a3e43ee1abdaac4fd7",
		);
	}
});

test("the trial rejects crossed keys, D4 acknowledgement, media, ratios and invalid durations", () => {
	const live = request();
	const { draft } = live;
	const url = "https://example.com/image.jpg";
	for (const changed of [
		{ ...live, key: { ...key, model: "seedance-1.0-pro-fast" } },
		{ ...live, key: { ...key, operation: "first-frame-to-video" as const } },
		{ ...live, key: { ...key, extra: true } },
		{ ...live, acknowledgeD4: true },
		{ ...live, draft: { ...draft, frames: [url] } },
		{ ...live, draft: { ...draft, references: [url] } },
		{ ...live, draft: { ...draft, options: { ...draft.options, aspect_ratio: "16:9" } } },
		{ ...live, draft: { ...draft, options: { ...draft.options, duration: "5" } } },
		request(6),
	]) {
		expect(resolveSeedanceTrial(changed, derivedVideoRows, evidence, "submit")).toBeNull();
	}
});

test("evidence drift, a copied digest or an already promoted row cannot authorize a trial", () => {
	const live = request();
	const held = derivedVideoRows.row(key);
	const trial = resolveSeedanceTrial(live, derivedVideoRows, evidence, "review");
	if (!held || !trial) throw Error("Missing Seedance Pro rows");
	const stale = { ...evidence, bytePlus: "a".repeat(64) };
	expect(resolveSeedanceTrial(live, derivedVideoRows, stale, "submit")).toBeNull();
	for (const row of [
		undefined,
		{ ...held, contract: trial.row.contract },
		{ ...held, save: undefined },
		{ ...held, d4: { d4: "declared" as const } },
		trial.row,
	]) {
		const rows = { ...derivedVideoRows, row: () => row };
		expect(resolveSeedanceTrial(live, rows, evidence, "submit")).toBeNull();
	}
});

for (const source of ["catalog", "rest"] as const) {
	test(`the trial checks the ${source} schema and its digest independently`, () => {
		const live = request();
		const schemas = derivedVideoRows.schemas(key);
		const entry = schemas?.[source];
		if (!schemas || !entry) throw Error("Missing Seedance Pro schemas");
		for (const changed of [
			{ ...entry, sha256: "a".repeat(64) },
			{ ...entry, schema: { ...entry.schema, description: "Altered" } },
			null,
		]) {
			const rows = { ...derivedVideoRows, schemas: () => ({ ...schemas, [source]: changed }) };
			expect(resolveSeedanceTrial(live, rows, evidence, "review")).toBeNull();
			expect(resolveSeedanceTrial(live, rows, evidence, "submit")).toBeNull();
		}
	});
}

test("Review and Jobs describe the Pro trial instead of promising an ordinary MP4 Save", () => {
	const trial = resolveSeedanceTrial(request(10), derivedVideoRows, evidence, "review");
	if (!trial) throw Error("Missing trial");
	const written = derivedVideoWording(trial.row, trial.input);
	const { bound, jobWording, frameProblem } = reviewWording(
		trial,
		seedanceTrialWording(written, trial.trial),
		undefined,
		[],
	);
	expect(frameProblem).toBeNull();
	expect(jobWording).toMatchObject({
		framing: bound.framing,
		save: bound.save,
		output: bound.output,
		d4: written.d4,
		samePath: written.samePath,
	});
	expect(bound.framing).toContain("Poyo.ai chooses the frame");
	expect(bound.framing).toContain("BytePlus");
	expect(bound.framing).toContain("exact dimensions are unknown");
	expect(bound.output).toContain("one video");
	expect(bound.output).toContain("not guaranteed");
	expect(bound.save).toContain("up to 512 MiB");
	expect(bound.save).toContain("2,176 pixels per edge");
	expect(bound.save).toContain("2,088,960 total pixels");
	expect(bound.save).toContain("export");
	expect(bound.save).toContain("may charge");
});
