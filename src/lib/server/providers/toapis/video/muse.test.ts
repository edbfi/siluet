import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { musePairs } from "../../../../../../tests/fixtures/video/muse-pairs";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import { d4Disclosure } from "../../../../shared/media-catalog/filtering";
import { museComposers } from "../../../../shared/media-catalog/toapis/video/muse";
import { videoQueueRowFor } from "../../../../shared/media-catalog/video-queue";
import { estimateDerivedPrice } from "../../../../shared/pricing/derived-estimate";
import {
	buildToapisDerivedVideoBody,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import { derivedVideoWording } from "../../../services/queue/derived-video/review";
import { unknownTotalAcceptance } from "../../../services/queue/derived-video/review/toapis/disclosures";
import { errorGuide } from "../error-guide";
import { toapisVideoQueueRowFor } from "../video-rows";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";
import { museBodyProblem, museCandidates, museEvidenceProblem } from "./muse";

const digest = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const links = [
	"https://first.example.org/a?sig=%2b+T#crop",
	"https://second.example.org/b?Sig=%2F",
];
const references = [...links, links[0]];
const generation = "bf1cf11749188eb566c02dfc4914a2d2c8cc23b2b5935abf0487c9975189201e";
test("Only the two documented Muse keys resolve in production", () => {
	expect(museCandidates).toHaveLength(2);
	expect(museComposers.map(({ key }) => key.operation)).toEqual([
		"text-to-video",
		"image-reference-to-video",
	]);
	for (const [index, composer] of museComposers.entries()) {
		const { key } = composer;
		expect(videoQueueRowFor(key)).toEqual(composer);
		expect(toapisVideoQueueRowFor(key)).toEqual(museCandidates[index]);
		expect(
			toapisVideoQueueRowFor({ ...key, provider: "poyo", route: "POST /api/generate/submit" }),
		).toBeUndefined();
		expect(
			toapisVideoQueueRowFor({ ...key, operation: "video-reference-to-video" }),
		).toBeUndefined();
	}
});

test("Muse refuses an unchanged descriptor after any evidence source changes", () => {
	const { key } = museCandidates[0];
	const generation = inventory.text.find((entry) => entry.model === key.model);
	if (!generation?.sha256) throw new Error("Missing generation page");
	const pins: { sha256: string }[] = [
		generation,
		sources.pages.catalog,
		videoStatusGuide,
		errorGuide,
	];
	for (const source of pins) {
		const previous = source.sha256;
		try {
			source.sha256 = "a".repeat(64);
			for (const { key } of museCandidates) expect(toapisVideoQueueRowFor(key)).toBeUndefined();
		} finally {
			source.sha256 = previous;
		}
	}
});

for (const row of museCandidates) {
	const { contract, ...descriptor } = row;
	const mode = row.key.operation;
	const guided = mode === "image-reference-to-video";
	const body = {
		model: "muse-video",
		prompt: "rain",
		resolution: "720p",
		n: 1,
		duration: 10,
		aspect_ratio: "16:9",
		disable_nsfw: false,
		...(guided && { image_urls: references }),
	};
	test(`Muse ${mode} binds all four pins, omissions and reviewed operation`, () => {
		expect(row.page).toEqual({ sha256: generation, accessed: "2026-12-13" });
		expect(row.catalog).toBe("f8da21172cbde7c3a1edbaccaa8068a2553c25f8722ec09bed25dd24ca06e486");
		expect(row.statusGuide).toBe(
			"36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
		);
		expect(row.errorGuide).toBe("73bdf2e2257cdfcbf1bad06ed16c5b53f17e95a9fe70c7c10bcec239b5c80e1a");
		expect(row.save).toMatchObject({ seconds: 10, basis: "provider" });
		expect(row.d4).toEqual({ d4: "open-absent" });
		expect(row.count).toBe(1);
		expect(row.recorded.map(({ wire }) => wire).sort()).toEqual(
			[
				"seconds",
				"duration_seconds",
				"size",
				"images",
				"image",
				"input_reference",
				"reference_images",
				"client_business_id",
				"callback_url",
				"metadata",
				"metadata.nsfw_check",
				"metadata.language",
				...(guided ? [] : ["image_urls"]),
			].sort(),
		);
		expect(contract).toBe(digest(descriptor));
		expect(museEvidenceProblem(row)).toBeNull();
		const stale = "a".repeat(64);
		for (const change of [
			{ combinations: [] },
			{ key: museCandidates.find((item) => item !== row)?.key },
		]) {
			const altered = { ...descriptor, ...change };
			expect(
				museEvidenceProblem({ ...altered, contract: digest(altered) } as typeof row),
			).toBeString();
		}
		expect(museEvidenceProblem({ ...row, contract: stale })).toBeString();
	});
	test(`Muse ${mode} materializes the exact canonical body before the adapter supplies its ID`, () => {
		const draft = createDerivedVideoDraft(
			row,
			" rain ",
			undefined,
			references.map((link) => ` ${link} `),
		);
		const result = validateDerivedVideoDraft(row, draft);
		if (!result.ok) throw new Error("Invalid Muse draft");
		expect<Record<string, unknown>>(buildToapisDerivedVideoBody(row, result.draft)).toEqual(body);
		for (const { duration, aspect_ratio, valid } of musePairs) {
			const materialized = buildToapisDerivedVideoBody(row, {
				...result.draft,
				options: { duration, aspect_ratio },
			});
			const sent = JSON.parse(JSON.stringify(materialized));
			expect(sent).toEqual({ ...body, duration, aspect_ratio });
			expect(museBodyProblem(row, sent) === null).toBe(valid);
		}
	});
	test(`Muse ${mode} rejects extra, missing or noncanonical wire values`, () => {
		for (const wire of Object.keys(body)) {
			const { [wire]: _, ...rest }: Record<string, unknown> = body;
			expect(museBodyProblem(row, rest)).toBeString();
		}
		for (const field of [
			...row.recorded.map(({ wire }) => wire),
			"quality",
			"audio",
			"seed",
			"image_with_roles",
			"reference_video_urls",
			"video_operation",
			"mode",
		]) {
			expect(museBodyProblem(row, { ...body, [field]: 1 })).toBeString();
		}
		for (const change of [
			{ model: "muse" },
			{ disable_nsfw: true },
			{ prompt: " rain" },
			{ prompt: " " },
			{ prompt: "🎬".repeat(1001) },
			{ n: 2 },
			{ aspect_ratio: "auto" },
			{ resolution: "720P" },
			{ resolution: "1080p" },
			...[1, 11, 2.1, "10"].map((duration) => ({ duration })),
			...[
				[],
				["http://example.org/a"],
				[`${links[0]} `],
				Array(10).fill(links[0]),
				[{ url: links[0] }],
			].map((image_urls) => ({ image_urls })),
		]) {
			expect(museBodyProblem(row, { ...body, ...change })).toBeString();
		}
		expect(museBodyProblem({ ...row, contract: "stale" }, body)).toBeString();
	});
	test(`Muse ${mode} distinguishes missing rates from malformed reference inputs`, () => {
		const quote = (change: Record<string, unknown>) =>
			estimateDerivedPrice({}, row, { ...body, ...change }, Date.now());
		const unpriced = { status: "unknown", reason: "unsupported-model", maxAttempts: 1 } as const;
		const invalid = { ...unpriced, reason: "unsupported-input" } as const;
		expect(quote({})).toEqual(unpriced);
		expect(quote({ model: "seedance-2-mini" })).toEqual(invalid);
		if (!guided) {
			expect(quote({ image_urls: [links[0]] })).toEqual(invalid);
			return;
		}
		for (const n of [1, 9])
			expect(quote({ image_urls: Array(n).fill(links[0]) })).toEqual(unpriced);
		for (const image_urls of [
			undefined,
			[],
			Array(10).fill(links[0]),
			[{ url: links[0] }],
			["http://example.org/a"],
			[` ${links[0]}`],
		])
			expect(quote({ image_urls })).toEqual(invalid);
		for (const role of ["image_with_roles", "video_with_roles", "audio_with_roles"])
			expect(quote({ [role]: [] })).toEqual(invalid);
	});
	test(`Muse ${mode} Review binds the chosen settings, omissions, cost and Save risk`, () => {
		const wording = derivedVideoWording(row, {
			aspect_ratio: "21:9",
			resolution: "720p",
			...(row.references && { image_urls: references }),
		});
		expect(wording.samePath).toContain(guided ? "Standard Seedance 2 Mini" : "Seedance 2.5");
		expect(wording.samePath).toContain("Muse Video was not tested individually against ToAPIs");
		expect(wording.samePath).toContain("2026-12-13");
		expect(wording.samePath).toContain(generation);
		expect(wording.d4).toEqual([d4Disclosure("toapis")]);
		if (guided) expect(wording.framing).toContain("720p · 21:9 · 3 reference images.");
		else {
			expect(wording.selection).toBe("Selected output · 720p · 21:9");
			expect(wording.framing).not.toContain("720p · 21:9");
		}
		expect(wording.framing).not.toContain("1,680 × 720");
		expect(wording.framing).toContain("64 MiB, 1,920 px per edge and 2,073,600 total pixels");
		if (guided)
			expect(derivedVideoWording(row, { ...body, image_urls: [links[0]] }).framing).toContain(
				"720p · 16:9 · 1 reference image.",
			);
		expect(wording.save).toContain("10 seconds");
		expect(wording.save).toContain("plus 1 second");
		expect(wording.save).toContain("billable");
		expect(wording.output).toContain("720p MP4 with sound");
		expect(wording.price).toContain("per second");
		expect(wording.price).toContain("rounding");
		expect(wording.acceptance).toBe(unknownTotalAcceptance);
		expect(wording.routing).toContain("metadata.nsfw_check");
		expect(wording.routing).toContain("metadata.language");
		expect(wording.routing).toContain("defaults");
		expect(wording.evidence?.url).toContain("/muse-video/generation");
		expect(JSON.stringify(wording)).not.toContain("example.org");
		if (row.references) {
			const limits = wording.references?.join(" ");
			for (const term of ["11 MiB", "combined", "reject", "order", "repeated", "never opens"])
				expect(limits).toContain(term);
		} else expect(wording.references).toBeNull();
	});
}
