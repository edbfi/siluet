import { expect, test } from "bun:test";
import { happyLinks, happyWanRequest } from "../../../../../tests/fixtures/video/poyo-happywan";
import {
	happyWanOperations,
	poyoHappyWanModels,
} from "../../../shared/media-catalog/poyo-happywan";
import { derivedVideoRows, parseDerivedVideoRequest, resolveDerivedVideo } from "./derived-video";
import { derivedVideoWording } from "./derived-video/review";

for (const model of poyoHappyWanModels)
	for (const operation of happyWanOperations)
		test(`Poyo.ai ${model} ${operation} limits prompts, media and every output cell against both schemas`, () => {
			const { row, operationKey, frames, references, draft, raw, request, expected } =
				happyWanRequest(model, operation);
			if (references)
				expect(
					parseDerivedVideoRequest(
						{ ...raw, draft: { ...draft, references: [{ role: "start", url: happyLinks[0] }] } },
						"review",
					),
				).toBeNull();
			expect(resolveDerivedVideo(request)?.body).toEqual(expected);
			if (frames?.length === 2) {
				const repeated = [happyLinks[0], happyLinks[0]];
				expect(
					resolveDerivedVideo({ ...request, draft: { ...draft, frames: repeated } })?.body.input
						.image_urls,
				).toEqual(repeated);
			}
			if (references) {
				const single = { ...draft, references: [happyLinks[0]], prompt: "  Image1  " };
				expect(resolveDerivedVideo({ ...request, draft: single })?.body.input).toEqual({
					...expected.input,
					reference_image_urls: single.references,
					prompt: "Image1",
				});
			}
			const invalidDrafts = [
				...[-1, 0, 1, 2.1, 46].map((duration) => ({
					...draft,
					options: { ...draft.options, duration },
				})),
				...[
					"output_format",
					"return_last_frame",
					"reference_task_type",
					"last_frame_url",
					"reference_audio_urls",
					"reference_video_urls",
					"callback_url",
				].map((name) => ({ ...draft, options: { ...draft.options, [name]: "invalid" } })),
				{ ...draft, prompt: "🌅".repeat(25001) },
				...(references
					? [
							{ ...draft, references: [] },
							{ ...draft, references: [...references, happyLinks[0]] },
							{ ...draft, references: ["https://user:password@example.org/input"] },
							{ ...draft, frames: [happyLinks[0]] },
						]
					: frames
						? [
								{ ...draft, frames: [...frames, happyLinks[0]] },
								{ ...draft, frames: frames.slice(1) },
								{
									...draft,
									frames: ["https://user:password@example.org/input", ...frames.slice(1)],
								},
							]
						: [
								{ ...draft, prompt: "   " },
								{ ...draft, frames: [happyLinks[0]] },
							]),
				...(!references ? [{ ...draft, references: [happyLinks[0]] }] : []),
				{ ...draft, frames: ["staged"], references: ["staged"] },
			];
			for (const draft of invalidDrafts)
				expect(resolveDerivedVideo({ ...request, draft })).toBeNull();
			for (const resolution of ["480p", "720p", "1080p"])
				for (const aspect_ratio of ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"]) {
					const offered =
						aspect_ratio !== "adaptive" &&
						(resolution !== "1080p" || ["16:9", "1:1", "9:16"].includes(aspect_ratio));
					const options = { ...draft.options, duration: 2, resolution, aspect_ratio };
					const body = resolveDerivedVideo({ ...request, draft: { ...draft, options } })?.body;
					expect(body).toEqual(
						offered ? { model, input: { ...expected.input, ...options } } : undefined,
					);
					if (body) {
						const words = derivedVideoWording(row, body.input);
						expect(references ? words.references?.[0] : words.selection).toContain(
							`${resolution} · ${aspect_ratio}`,
						);
					}
				}
			for (const source of ["catalog", "rest"] as const) {
				const schemas = structuredClone(derivedVideoRows.schemas(operationKey));
				if (!schemas?.rest) throw new Error("Missing HappyWan schemas");
				const changed = schemas[source]?.schema as {
					properties: { duration: { default: number } };
				};
				changed.properties.duration.default = 8;
				expect(
					resolveDerivedVideo(request, { ...derivedVideoRows, schemas: () => schemas }),
				).toBeNull();
			}
		});
