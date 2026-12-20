import { expect, test } from "bun:test";
import type { RequestEvent } from "@sveltejs/kit";
import {
	samplingRepresentative as model,
	samplingRequest,
} from "../../../../../tests/fixtures/gemini-sampling";
import { miniTextKey } from "../../../shared/media-catalog/toapis-mini";
import { fileAction } from "../file-edit/http";
import { queueAction } from "./http";
import { videoAction } from "./video-http";

const file = {
	kind: "file",
	stage: {
		mime: "image/png",
		transform: "original",
		draft: crypto.randomUUID(),
		handle: crypto.randomUUID(),
		digest: "a".repeat(64),
		size: 3,
		deadline: 1_800_000_000_000,
	},
};

for (const action of ["review", "submit"] as const) {
	for (const staged of [false, true]) {
		const operation = staged ? "reference-image-edit" : "text-to-image";
		const endpoint = `/image/${staged ? "file-" : ""}${action === "review" ? "review" : "queue"}`;
		async function post(literals: string) {
			const seen: unknown[] = [];
			const batch =
				action === "review"
					? {
							composer: crypto.randomUUID(),
							revision: 1,
							attachments: staged ? [crypto.randomUUID()] : [],
						}
					: undefined;
			const observations: unknown[] = [];
			const service = {
				observe: async (_owner: string, editor: unknown) => {
					observations.push(editor);
					return null;
				},
				[action]: async (_owner: unknown, input: unknown) => {
					seen.push(input);
					return { ok: true };
				},
			};
			const body = JSON.stringify({
				batch,
				operationKey: {
					provider: "toapis",
					route: "POST /v1/images/generations",
					model,
					operation,
				},
				draft: {
					model,
					operation,
					prompt: "Clouds",
					options: {
						size: "1:1",
						...samplingRequest(model, {}, { mimeType: "image/jpeg" }).options,
						literal: null,
					},
					...(staged && { references: [file] }),
				},
				count: 1,
				retryLimit: 0,
				acceptUnknown: action === "submit",
				...(action === "submit" && { token: "reviewed" }),
			}).replace('"literal":null', literals);
			const event = {
				request: new Request(`https://studio.test${endpoint}`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body,
				}),
				locals: {
					owner: "creator",
					session: { username: "creator", digest: "d".repeat(64) },
					studio: { queue: service, files: service },
				},
			} as unknown as RequestEvent;
			const response = staged
				? await fileAction(event, action, "image")
				: await queueAction(event, action);
			expect(observations).toEqual(batch ? [{ ...batch, session: "d".repeat(64) }] : []);
			return { status: response.status, seen };
		}

		if (action === "review") {
			test(`${endpoint} observes the revision even when option validation cannot finish`, async () => {
				const nested = `${"[".repeat(10_000)}null${"]".repeat(10_000)}`;
				expect(await post(`"unrelated":${nested}`)).toEqual({ status: 400, seen: [] });
			});
		}
		test.each([
			'"metadata.temperature":1e-400',
			'"metadata.topP":0.10000000000000001',
			'"metadata.imageOutputOptions.compressionQuality":73.0000000000000001',
			'"metadata.thinkingConfig.thinkingBudget":24576.000000000001',
		])(`${endpoint} refuses lossy JSON %s before dispatch`, async (literals) => {
			expect(await post(literals)).toEqual({ status: 400, seen: [] });
		});
		test(`${endpoint} keeps equivalent JSON option numbers`, async () => {
			const { status, seen } = await post(
				'"metadata.temperature":-0,"metadata.topP":1e-400,"metadata.topP":9.500e-1,"metadata.imageOutputOptions.compressionQuality":7.3e1,"metadata.thinkingConfig.thinkingBudget":2.4576e4',
			);
			expect(status).toBe(200);
			expect(seen).toMatchObject([
				{
					draft: {
						options: {
							"metadata.temperature": -0,
							"metadata.topP": 0.95,
							"metadata.imageOutputOptions.compressionQuality": 73,
							"metadata.thinkingConfig.thinkingBudget": 24576,
						},
					},
				},
			]);
		});
	}
}

const image = "https://images.example.com/first.png";
for (const action of ["review", "submit"] as const) {
	const submit = action === "submit";
	const local = (mime: string) =>
		submit
			? { kind: "file", stage: { ...file.stage, mime, generation: 1 } }
			: { kind: "pending", draft: file.stage.draft, generation: 1 };
	for (const [operation, media, service, model = miniTextKey.model] of [
		["text-to-video", {}, undefined, "wan2.6"],
		["first-frame-to-video", { frames: [image] }, undefined, "wan2.6"],
		["first-frame-to-video", { frames: [image] }, undefined, "kling-v3-omni"],
		[
			"first-and-last-frame-to-video",
			{ frames: [image, "https://images.example.com/last.png"] },
			undefined,
			"kling-v3-omni",
		],
		["first-frame-to-video", { frames: [image] }, undefined, "kling-4.0-flash"],
		["text-to-video", {}, undefined, "grok-video-1.5"],
		["image-reference-to-video", { references: [image] }, undefined, "grok-video-1.5"],
		["first-frame-to-video", { frames: [image] }, undefined, "grok-video-1.5"],
		[
			"first-and-last-frame-to-video",
			{ frames: [image, "https://images.example.com/last.png"] },
			undefined,
			"grok-video-1.5",
		],
		["text-to-video", {}, undefined, "happyhorse-1.1"],
		["image-reference-to-video", { references: [image] }, undefined, "happyhorse-1.1"],
		["first-frame-to-video", { frames: [image] }, undefined, "happyhorse-1.1"],
		["text-to-video", {}, undefined, "seedance-2"],
		["first-frame-to-video", { frames: [image] }, undefined, "seedance-2-fast"],
		[
			"first-and-last-frame-to-video",
			{ frames: [image, "https://images.example.com/last.png"] },
			undefined,
			"seedance-2",
		],
		["first-frame-to-video", { frames: [image] }, undefined, "seedance-2-5-flash"],
		["text-to-video", {}],
		["first-frame-to-video", { frames: [image] }],
		["first-and-last-frame-to-video", { frames: [image, "https://images.example.com/last.png"] }],
		["image-reference-to-video", { references: [image] }],
		["video-reference-to-video", { references: ["https://videos.example.com/a.mp4"] }],
		[
			"multimodal-reference-to-video",
			{ references: [image], referenceAudio: "https://audio.example.com/a.wav" },
		],
		["first-frame-to-video", { frames: [local("image/png")] }, "frames"],
		["video-reference-to-video", { references: [local("video/mp4")] }, "miniMp4"],
		["multimodal-reference-to-video", { references: [image, local("audio/wav")] }, "wav"],
	] as const) {
		const flashFrame = model === "kling-4.0-flash";
		const omni = model === "kling-v3-omni";
		const noSeed = model === "grok-video-1.5" || flashFrame || omni;
		const endpoint = `/video/${service ? "file-" : ""}${submit ? "queue" : "review"}`;
		test(`${endpoint} requires lossless ${model} integers for ${operation}`, async () => {
			const raw = JSON.stringify({
				operationKey: { ...miniTextKey, model, operation },
				draft: {
					model,
					operation,
					prompt: omni
						? operation === "first-frame-to-video"
							? "<<<image_1>>>"
							: "<<<image_1>>> <<<image_2>>>"
						: "Clouds",
					...media,
					options: {
						...(omni
							? { mode: "pro", aspect_ratio: "16:9", watermark: false, audio: false }
							: flashFrame
								? { watermark: false }
								: model === "wan2.6"
									? {
											...(operation === "text-to-video"
												? { size: "1920*1080" }
												: { resolution: "1080p" }),
											watermark: false,
											prompt_extend: true,
											audio: true,
										}
									: model === "happyhorse-1.1"
										? {
												resolution: "720P",
												watermark: false,
												...(operation !== "first-frame-to-video" && { aspect_ratio: "16:9" }),
											}
										: {
												resolution: "720p",
												...(model === "seedance-2-5-flash"
													? { watermark: false }
													: { aspect_ratio: "16:9" }),
												...(!noSeed && { generate_audio: true }),
											}),
						duration: 10,
						...(!noSeed && { seed: 42 }),
					},
				},
				count: 1,
				retryLimit: 0,
				acceptUnknown: submit,
				...(submit && { token: "reviewed" }),
				...(submit &&
					(service || operation === "multimodal-reference-to-video") && { acceptTerms: true }),
			});
			const maxSeed = model === "happyhorse-1.1" ? 2147483647 : 4294967295;
			for (const [original, literal, status] of [
				noSeed
					? (['"duration":10', '"duration":10.0', 200] as const)
					: (['"duration":10,"seed":42', '"duration":10.0,"seed":42e0', 200] as const),
				['"duration":10', '"duration":10.0000000000000001', 400],
				...(noSeed
					? []
					: ([
							['"seed":42', '"seed":42.000000000000001', 400],
							['"seed":42', `"seed":${maxSeed}.0000000001`, 400],
							['"seed":42', '"seed":1e-400', 400],
						] as const)),
				['"count":1', '"count":1.0000000000000001', 400],
				['"retryLimit":0', '"retryLimit":1e-400', 400],
			] as const) {
				const seen: unknown[] = [];
				const queue = {
					[action]: async (_scope: unknown, input: unknown) => {
						seen.push(input);
						return { ok: true };
					},
				};
				const event = {
					request: new Request(`https://studio.test${endpoint}`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: raw.replace(original, literal),
					}),
					locals: {
						owner: "creator",
						session: { username: "creator", digest: "d".repeat(64) },
						studio: service ? { files: { [service]: queue } } : { derivedVideoQueue: queue },
					},
				} as unknown as RequestEvent;
				const response = service
					? await fileAction(event, action, "video")
					: await videoAction(event, action);
				expect(response.status, literal).toBe(status);
				if (status === 400) expect(seen).toEqual([]);
				else
					expect(seen).toMatchObject([
						{ draft: { options: { duration: 10, ...(!noSeed && { seed: 42 }) } } },
					]);
			}
		});
	}
}
