import { expect, test } from "bun:test";
import { happyAudio, happyImages } from "../../../../../tests/fixtures/video/poyo-happywan";
import { happyWanFrame } from "../../../shared/media-catalog/happywan";
import { validateBody } from "../../../shared/media-catalog/schema";
import { type VideoComposerRow, videoQueueRowFor } from "../../../shared/media-catalog/video-queue";
import { rectangular } from "../../../shared/video-studio/cells";
import {
	buildDerivedVideoBody,
	buildToapisDerivedVideoBody,
	createDerivedVideoDraft,
	selectableValue,
	validateDerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import { reviewedRules } from "../../providers/poyo/catalog/rules";
import { videoDispositions } from "../../providers/poyo/catalog/video/dispositions";
import { happyWanGenerationMatches } from "../../providers/poyo/catalog/video/happywan";
import { happyWanReferenceBodyProblem } from "../../providers/toapis/video/happywan";
import { parseDerivedVideoRequest } from "./derived-video/request";
import { inputVerdict } from "./derived-video/review/poyo/frames";
import { derivedVideoRows, resolveQueueVideo } from "./derived-video/rows";

// SPEC-gallery-sizes.md. Keep the expected keys and choices independent of both projections.
const tiers = ["480p", "720p", "1080p"];
const ratios = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"];
const omitted1080: Partial<Record<string, { width: number; height: number }>> = {
	"21:9": { width: 2206, height: 946 },
	"4:3": { width: 1664, height: 1248 },
	"3:4": { width: 1248, height: 1664 },
};
const images = [happyImages[2], happyImages[0]];
const padded = images.map((url) => ` ${url} `);

function checkSizes(key: VideoComposerRow["key"]) {
	const { provider, model, operation } = key;
	const poyo = provider === "poyo";
	const ui = videoQueueRowFor(key);
	const row = derivedVideoRows.row(key);
	if (!ui || !row) throw Error("Missing HappyWan key");
	expect(ui.key).toEqual(key);
	expect(row.key).toEqual(key);
	const ratioWire = poyo ? "aspect_ratio" : "ratio";
	const values = ui.fields.find((field) => field.wire === ratioWire)?.values ?? [];

	// Only draft validation sees the extra choices. Keep Queue and the wire builders on live rows.
	const view: VideoComposerRow = {
		...ui,
		cells: rectangular({ resolution: tiers, [ratioWire]: ratios }),
		fields: ui.fields.map((field) =>
			!poyo && field.wire === "ratio"
				? { ...field, values: [...(field.values ?? []), "adaptive"] }
				: field,
		),
	};
	const text = operation === "text-to-video";
	const refs = operation === "reference-to-video" || operation === "multimodal-reference-to-video";
	const audio = refs && (!poyo || model === "happywan");
	const frames = text || refs ? [] : images.slice(0, operation === "first-frame-to-video" ? 1 : 2);
	const base = createDerivedVideoDraft(ui, text ? " Sunrise " : "  ", padded, padded);
	expect(base.options).toMatchObject({ resolution: "1080p", [ratioWire]: "16:9" });
	const counts = { offered: 0, fixed: 0, adaptive: 0 };
	for (const resolution of tiers) {
		expect(selectableValue(ui, base.options, "resolution", resolution)).toBe(true);
		for (const ratio of ratios) {
			const draft = {
				...base,
				options: poyo
					? { duration: 45, resolution, aspect_ratio: ratio, generate_audio: false }
					: { duration: 45, resolution, ratio, audio: false, watermark: true },
				...(audio && { referenceAudio: ` ${happyAudio} ` }),
			};
			const request = parseDerivedVideoRequest({
				operationKey: key,
				draft,
				count: 1,
				retryLimit: 0,
				acceptUnknown: false,
			});
			if (!request) throw Error("Invalid HappyWan request");
			const fixed = resolution === "1080p" ? omitted1080[ratio] : undefined;
			const offered = ratio !== "adaptive" && !fixed;
			const enabled =
				values.includes(ratio) &&
				selectableValue(ui, { ...base.options, resolution }, ratioWire, ratio);
			expect(enabled).toBe(offered);
			expect(validateDerivedVideoDraft(ui, draft).ok).toBe(offered);
			expect(validateDerivedVideoDraft(row, request.draft).ok).toBe(offered);
			const live = resolveQueueVideo(request, derivedVideoRows);
			expect(live !== null).toBe(offered);
			counts[live ? "offered" : ratio === "adaptive" ? "adaptive" : "fixed"]++;

			const valid = validateDerivedVideoDraft(view, request.draft);
			if (!valid.ok) throw Error(`${resolution} ${ratio} ${JSON.stringify(valid.errors)}`);
			const expected = {
				duration: 45,
				resolution,
				reference_task_type: refs ? "reference" : "auto",
				output_format: "mp4",
				return_last_frame: false,
				...(text && { prompt: "Sunrise" }),
			};
			if (poyo) {
				const body = buildDerivedVideoBody(row, valid.draft);
				if (live) expect(live.body).toEqual(body);
				expect(JSON.parse(JSON.stringify(body))).toStrictEqual({
					model,
					input: {
						...expected,
						aspect_ratio: ratio,
						generate_audio: false,
						...(frames.length > 0 && { image_urls: frames }),
						...(refs && { reference_image_urls: images }),
						...(audio && { reference_audio_urls: [happyAudio] }),
					},
				});
				const schemas = derivedVideoRows.schemas(key);
				if (!schemas?.rest) throw Error("Missing HappyWan schemas");
				expect(happyWanGenerationMatches(row, schemas, body.input, valid.draft)).toBe(true);
				expect(
					validateBody(schemas, body.input, reviewedRules, {
						model,
						operation,
						dispositions: videoDispositions,
					}),
				).toEqual([]);
				const verdict = inputVerdict(row, body.input);
				if (fixed) expect(verdict).toMatchObject({ frame: fixed, basis: { kind: "stated" } });
				if (ratio === "adaptive") expect(verdict).not.toHaveProperty("frame");
			} else {
				const body = buildToapisDerivedVideoBody(row, valid.draft);
				if (live) expect(live.body).toEqual(body);
				expect(JSON.parse(JSON.stringify(body))).toStrictEqual({
					...expected,
					model,
					ratio,
					audio: false,
					watermark: true,
					disable_nsfw: false,
					...(frames.length > 0 && {
						image_with_roles: frames.map((url, i) => ({
							url,
							role: i ? "last_frame" : "first_frame",
						})),
					}),
					...(refs && {
						reference_images: images,
						audio_with_roles: [{ url: happyAudio, role: "reference_audio" }],
					}),
				});
				if (refs) expect(happyWanReferenceBodyProblem(row, body, valid.draft)).toBe(false);
				if (fixed) expect(happyWanFrame(body)).toMatchObject(fixed);
				if (ratio === "adaptive") expect(happyWanFrame(body)).toBeUndefined();
			}
		}
	}
	expect(counts).toEqual({ offered: 15, fixed: 3, adaptive: 3 });
}

for (const provider of ["poyo", "toapis"] as const) {
	const route =
		provider === "poyo"
			? ({ provider, route: "POST /api/generate/submit" } as const)
			: ({ provider, route: "POST /v1/videos/generations" } as const);
	const reference = provider === "poyo" ? "reference-to-video" : "multimodal-reference-to-video";
	for (const model of ["happywan", "happywan-prime"])
		for (const operation of [
			"text-to-video",
			"first-frame-to-video",
			"first-and-last-frame-to-video",
			reference,
		] as const)
			test(`${provider} ${model} ${operation} offers 15 sizes and serializes all 21 offline`, () =>
				checkSizes({ ...route, model, operation }));
}
