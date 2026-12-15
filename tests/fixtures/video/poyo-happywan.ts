import { videoQueueRowFor } from "../../../src/lib/server/providers/poyo/video-queue";
import { parseDerivedVideoRequest } from "../../../src/lib/server/services/queue/derived-video";
import type {
	happyWanOperations,
	poyoHappyWanModels,
} from "../../../src/lib/shared/media-catalog/poyo-happywan";
import { createDerivedVideoDraft } from "../../../src/lib/shared/video-studio/derived-video";
export const happyLinks = [
	"https://images.example.com/one.jpg?q=secret-link#one",
	"http://media.example.org/image.jpg?q=secret-link#two",
];

export const happyAudio = "https://sound.example.org/guide.wav?signature=secret-link#track";
export const happyImages = Array.from({ length: 11 }, (_, i) =>
	i < 2 ? happyLinks[i] : `https://images.example.com/${i}.png?sig=secret-link#frame`,
);

export function happyWanRequest(
	model: (typeof poyoHappyWanModels)[number],
	operation: (typeof happyWanOperations)[number],
) {
	const operationKey = {
		provider: "poyo",
		model,
		route: "POST /api/generate/submit",
		operation,
	} as const;
	const row = videoQueueRowFor(operationKey);
	if (!row) throw new Error("Missing HappyWan row");
	const frames = row.frames ? happyLinks.slice(0, row.frames.length) : undefined;
	const references = row.references
		? Array.from({ length: 10 }, (_, i) => happyLinks[i % 2])
		: undefined;

	const base = createDerivedVideoDraft(
		row,
		frames || references ? "   " : "🌅".repeat(25000),
		frames?.map((url) => ` ${url} `),
		references?.map((url) => ` ${url} `),
	);
	const draft = { ...base, options: { ...base.options, generate_audio: false, duration: 45 } };
	const raw = { draft, operationKey, count: 1, retryLimit: 0, acceptUnknown: false };
	const request = parseDerivedVideoRequest(raw, "review");
	if (!request) throw new Error("Invalid HappyWan draft");
	const expected = {
		model,
		input: {
			...(frames
				? { image_urls: frames }
				: references
					? { reference_image_urls: references }
					: { prompt: draft.prompt }),
			...draft.options,
			output_format: "mp4",
			return_last_frame: false,
			reference_task_type: references ? "reference" : "auto",
		},
	};

	return { row, operationKey, frames, references, draft, raw, request, expected };
}
