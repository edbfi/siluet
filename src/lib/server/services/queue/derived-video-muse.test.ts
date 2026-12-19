import { expect, test } from "bun:test";
import { slotPlaceholder } from "../../../shared/image-studio/file-edit";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { videoQueueRowFor } from "../../providers/poyo/video-queue";
import {
	derivedVideoRows,
	parseDerivedVideoRequest,
	resolveDerivedVideo,
	resolveQueueVideo,
} from "./derived-video";

// Poyo.ai's Muse Video 2 manual (d7b3ef80, "Input modes") selects the workflow by the
// media fields present. The reference offer is G8b's first ten public images only.
const model = "muse-video-2";
const link = "https://images.example.org/bridge.jpg";
const limit = "🌉".repeat(1000);

test.each(["text-to-video", "reference-to-video", "first-frame-to-video"] as const)(
	"Muse Video 2 %s allows only its reviewed 720p framing and media",
	(operation) => {
		const operationKey = {
			provider: "poyo",
			model,
			route: "POST /api/generate/submit",
			operation,
		} as const;
		const row = videoQueueRowFor(operationKey);
		if (!row) throw new Error("Missing Muse Video 2 operation");
		const draft = createDerivedVideoDraft(row, "  A bridge  ", [link], [link]);
		const { options } = draft;
		const parse = (change: Record<string, unknown> = {}) =>
			parseDerivedVideoRequest({
				operationKey,
				draft: { ...draft, ...change },
				count: 1,
				retryLimit: 0,
				acceptUnknown: false,
			});
		const resolve = (change?: Record<string, unknown>) => {
			const live = parse(change);
			return live && (resolveDerivedVideo(live)?.body ?? null);
		};
		const guided = operation === "reference-to-video";
		const opening = operation === "first-frame-to-video";
		const expected = {
			prompt: "A bridge",
			resolution: "720p",
			duration: 5,
			...(opening ? { image_urls: [link] } : { aspect_ratio: "16:9" }),
			...(guided && { reference_image_urls: [link] }),
		};
		expect(resolve()).toEqual({ model, input: expected });
		for (let duration = 4; duration <= 30; duration++) {
			if (opening)
				expect(resolve({ options: { duration } })).toEqual({
					model,
					input: { ...expected, duration },
				});
			for (const aspect_ratio of ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"])
				expect(resolve({ options: { ...options, aspect_ratio, duration } })).toEqual({
					model,
					input: { ...expected, aspect_ratio, duration },
				});
		}
		expect(resolve({ prompt: limit })?.input.prompt).toBe(limit);
		if (opening) {
			const placeholder = parse({ frames: [slotPlaceholder(1)] });
			if (!placeholder) throw new Error("Missing frame draft");
			expect(resolveQueueVideo(placeholder, derivedVideoRows, "review")).toBeNull();
			expect(resolveQueueVideo(placeholder, derivedVideoRows, "submit")).toBeNull();
		}
		if (guided) {
			const references = Array.from({ length: 10 }, (_, index) => `${link}?slot=${index}`);
			expect(resolve({ references })?.input.reference_image_urls).toEqual(references);
		}
		for (const change of [
			{ prompt: " " },
			{ prompt: `${limit}a` },
			{ frames: [] },
			{ frames: [link, `${link}?end`] },
			{ frames: [""] },
			{ frames: ["http://127.0.0.1/image"] },
			{ frames: ["https://user:pass@images.example.org/image"] },
			{ frames: [`${link}\ud800`] },
			{ frames: [{ kind: "file", stage: "local" }] },
			{ referenceAudio: link },
			{ referenceVideo: link },
			{ references: [] },
			{ references: guided ? Array(11).fill(link) : [link] },
			{ references: [{ kind: "file", stage: "local" }] },
			{ references: ["http://127.0.0.1/image"] },
			{ references: ["https://user:pass@images.example.org/image"] },
		])
			expect(resolve(change)).toBeNull();
		for (const wire of [
			"image_urls",
			"reference_image_urls",
			"reference_audio_urls",
			"reference_video_urls",
			"video_url",
		])
			for (const value of wire === "video_url" ? ["", link] : [[], [link]]) {
				expect(resolve({ [wire]: value })).toBeNull();
				expect(resolve({ options: { ...options, [wire]: value } })).toBeNull();
			}
		for (const change of [
			...[-1, 3, 5.5, 31, "5"].map((duration) => ({ duration })),
			{ resolution: "1080p" },
			{ aspect_ratio: "auto" },
			{ aspect_ratio: "adaptive" },
			{ aspect_ratio: "" },
			{ enable_safety_checker: false },
			{ generate_audio: true },
			{ audio: true },
			{ n: 1 },
			{ seed: 1 },
			{ callback_url: link },
		])
			expect(resolve({ options: { ...options, ...change } })).toBeNull();

		// A field added by the catalog bypasses draft parsing. Verify the outgoing mode too.
		const images = [link, `${link}?second`];
		const live = parse(guided ? { references: images } : {});
		const schemas = derivedVideoRows.schemas(operationKey);
		if (!live || !schemas) throw new Error("Missing Muse Video 2 schemas or draft");
		expect(
			resolveDerivedVideo(live, {
				...derivedVideoRows,
				schemas: () => ({ ...schemas, rest: null }),
			}),
		).toBeNull();

		const replacements: Record<string, string | number | string[]>[] = [
			{ prompt: "Replaced" },
			{ duration: 30 },
			{ aspect_ratio: "4:3" },
			{ resolution: "1080p" },
			{ image_urls: [`${link}?replacement`] },
			{ reference_image_urls: [] },
			{ reference_audio_urls: [] },
			{ reference_video_urls: [] },
			{ video_url: "" },
			{ reference_image_urls: [...images].reverse() },
			{ reference_audio_urls: [link] },
			{ reference_video_urls: [link] },
			{ video_url: link },
		];
		for (const change of replacements) {
			const fixed = { ...row.fixed, ...change };
			expect(
				resolveDerivedVideo(live, { ...derivedVideoRows, row: () => ({ ...row, fixed }) }),
			).toBeNull();
		}
	},
);
