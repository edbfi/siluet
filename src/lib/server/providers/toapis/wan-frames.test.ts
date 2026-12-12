import { expect, test } from "bun:test";
import { wanFrameComposers } from "../../../shared/media-catalog/toapis-video-rows";
import { videoQueueRowFor } from "../../../shared/media-catalog/video-queue";
import {
	buildToapisDerivedVideoBody,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import { toapisVideoQueueRowFor } from "./video-rows";

const start = "https://first.example.com/one.jpg?q=test#frag";
const end = "https://last.example.com/two.png?q=two#ok";

test("G11b publishes both frame keys for each Wan 3.0 ID", () => {
	expect(wanFrameComposers.map(({ key }) => [key.model, key.operation])).toEqual(
		["wan3.0-video", "wan3.0-video-prime"].flatMap((model) =>
			["first-frame-to-video", "first-and-last-frame-to-video"].map((operation) => [
				model,
				operation,
			]),
		),
	);
	for (const { key } of wanFrameComposers) {
		expect(videoQueueRowFor(key)?.key).toEqual(key);
		expect(toapisVideoQueueRowFor(key)?.key).toEqual(key);
	}
});

for (const composer of wanFrameComposers) {
	const row = toapisVideoQueueRowFor(composer.key);
	if (!row) throw new Error("Missing Wan frame descriptor.");
	const { model, operation } = row.key;
	const paired = operation === "first-and-last-frame-to-video";
	const links = paired ? [start, end] : [start];
	const draft = createDerivedVideoDraft(row, "   ", links);
	test(`${model} ${operation} accepts only 12 cells at each fixed duration and omits blank inputs`, () => {
		expect(row.localFrames).toBeUndefined();
		expect(row.recorded?.some(({ wire }) => wire === "image_with_roles")).toBe(false);
		expect(draft.options).toEqual({
			duration: 5,
			resolution: "720p",
			ratio: "16:9",
			audio: true,
			watermark: false,
			prompt_extend: true,
		});
		expect(row.cells?.offered).toHaveLength(12);
		for (const resolution of ["480p", "720p", "1080p"])
			for (const ratio of ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"])
				for (let duration = 2; duration <= 30; duration++) {
					const options = { ...draft.options, resolution, ratio, duration };
					const result = validateDerivedVideoDraft(row, {
						...draft,
						options: { ...options, "metadata.negative_prompt": "   " },
					});
					expect(result.ok).toBe(resolution !== "1080p" && ratio !== "adaptive");
					if (result.ok)
						expect<Record<string, unknown>>(buildToapisDerivedVideoBody(row, result.draft)).toEqual(
							{
								...options,
								model,
								disable_nsfw: false,
								image_with_roles: links.map((url, i) => ({
									url,
									role: i ? "last_frame" : "first_frame",
								})),
							},
						);
				}
	});
	test(`${model} ${operation} confines links, aliases and optional text to their respective envelopes`, () => {
		const max =
			start + "é".repeat(Math.floor((2048 - start.length) / 2)) + "a".repeat(start.length % 2);
		const link = (url: string) => [url, ...links.slice(1)];
		const text = "🙂".repeat(1000);
		const valid = {
			...draft,
			frames: link(` ${max} `),
			prompt: text,
			options: { ...draft.options, "metadata.negative_prompt": text },
		};
		const result = validateDerivedVideoDraft(row, valid);
		expect(result.ok && result.draft.frames).toEqual(link(max));
		for (const mutation of [
			{ frames: [] },
			{ frames: [...links, end] },
			{ frames: link(`${max}a`) },
			{ frames: link("http://www.example.org/x") },
			{ frames: link("https://127.0.0.1/a") },
			{ frames: link("https://user@img.example.com/a") },
			{ frames: link("file:///tmp/x") },
			{ frames: link(end), references: [] },
			{ frames: [{ url: start, role: "last_frame" }] },
			{ image_with_roles: [] },
			...(paired ? [{ frames: [start] }, { frames: [start, ` ${start} `] }] : []),
			{ prompt: `${text}a` },
			...[
				{ "metadata.negative_prompt": `${text}a` },
				{ duration: -1 },
				{ duration: 1 },
				{ duration: 31 },
				{ seconds: 5 },
				{ aspect_ratio: "4:3" },
				{ generate_audio: true },
				{ reference_images: [] },
				{ client_business_id: "x" },
				{ disable_nsfw: true },
			].map((edit) => ({ options: { ...valid.options, ...edit } })),
		])
			expect(validateDerivedVideoDraft(row, { ...valid, ...mutation }).ok).toBe(false);
	});
}
