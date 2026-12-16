import { expect, test } from "bun:test";
import { restoreHappyWanPrompt } from "../../../shared/video-studio/happywan-extension";
import { happyWanExtension } from "./happywan-extension";

const url = "https://media.example.org/scene.mov?signature=a%2Bb%3D&part=2#one";
const frame = { role: "reference_video", url: ` ${url} ` };
const draft = {
	prompt: "  A lantern swings.  ",
	direction: "before",
	frames: [frame],
	duration: 5,
	resolution: "1080p",
	audio: true,
};
const operation = "video-extension";
const poyo = { provider: "poyo", route: "POST /api/generate/submit", operation };
const toapis = { provider: "toapis", route: "POST /v1/videos/generations", operation };

for (const provider of [poyo, toapis]) {
	const api = provider === toapis;
	const choice = api ? { ...draft, watermark: false } : draft;
	const key = { ...provider, model: "happywan" };
	const name = provider.provider;
	for (const model of ["happywan", "happywan-prime"] as const) {
		test(`${name} ${model} sends only one clip, the selected end and Adaptive at every tier`, () => {
			for (const resolution of ["480p", "720p", "1080p"] as const)
				for (const direction of ["before", "after"] as const) {
					const before = direction === "before";
					const duration = before ? 2 : 45;
					const audio = !before;
					const watermark = resolution === "720p";
					const source = before ? url : url.replace("scene.mov", "scene.mp4");
					const result = happyWanExtension(
						{ ...provider, model },
						{
							...choice,
							frames: [{ ...frame, url: ` ${source} ` }],
							resolution,
							direction,
							duration,
							audio,
							...(api && { watermark }),
						},
					);
					if (!result) throw Error("No extension");
					const subject = api ? "Video 1" : "Video1";
					const instruction =
						"Extend " +
						subject +
						(before ? " only before its first frame." : " only after its last frame.");
					const prompt = `${instruction}\nA lantern swings.`;
					const fields = {
						resolution,
						duration,
						prompt,
						reference_task_type: "extend",
						output_format: "mp4",
						return_last_frame: false,
					};
					expect(result.body).toStrictEqual(
						api
							? {
									...fields,
									model,
									video_with_roles: [{ role: "reference_video", url: source }],
									ratio: "adaptive",
									audio,
									watermark,
									disable_nsfw: false,
								}
							: {
									model,
									input: {
										...fields,
										reference_video_urls: [source],
										aspect_ratio: "adaptive",
										generate_audio: audio,
									},
								},
					);
					expect(result.hostname).toBe("media.example.org");
					expect(result.instruction).toBe(instruction);
					expect(JSON.stringify(result.preview)).not.toMatch(
						/media\.example|scene\.|signature|lantern|#one/,
					);
				}
		});
	}
	test(
		name +
			" extension refuses other operations, crossed routes, overrides and unsupported controls",
		() => {
			expect(happyWanExtension(key, choice)).not.toBeNull();
			for (const override of [
				{ provider: api ? "poyo" : "toapis" },
				{ operation: "reference-to-video" },
				{ model: "happywan-pro" },
				{ route: "POST /videos" },
				{ callback: "yes" },
			])
				expect(happyWanExtension({ ...key, ...override }, choice)).toBeNull();
			for (const patch of [
				{ direction: "both" },
				{ direction: ["before", "after"] },
				{ direction: undefined },
				{ prompt: "  " },
				{ duration: 1 },
				{ duration: 46 },
				{ duration: -1 },
				{ duration: 2.1 },
				{ resolution: "4k" },
				{ ratio: "16:9" },
				{ aspect_ratio: "adaptive" },
				{ audio: 1 },
				{ watermark: api ? 0 : false },
				{ seed: 0 },
				{ promptTemplate: "override" },
				{ reference_video_urls: [url] },
				{ metadata: {} },
				{ callback_url: url },
				{ trace_id: "id" },
				{ client_business_id: "known" },
			])
				expect(happyWanExtension(key, { ...choice, ...patch })).toBeNull();
		},
	);
	test(`${name} extension applies the public URL limit to the complete trimmed clip link`, () => {
		const http = "http://media.example.org/";
		const exact = http + "é".repeat(1000) + "x".repeat(48 - http.length);
		const send = (frames: unknown[]) => happyWanExtension(key, { ...choice, frames });
		expect(send([{ ...frame, url: ` ${exact} ` }])).not.toBeNull();
		for (const frames of [
			[],
			[frame, frame],
			Array(10).fill(frame),
			Array(11).fill(frame),
			[{ ...frame, role: "first_frame" }],
			[{ ...frame, task_id: "prior" }],
		])
			expect(send(frames)).toBeNull();
		for (const value of [
			"",
			`${exact}x`,
			"https://me:password@media.example.org/",
			"http://127.0.0.1/",
			"file:///tmp/scene.mp4",
		])
			expect(send([{ ...frame, url: value }])).toBeNull();
	});
	test(
		name +
			" counts the instruction and newline and removes exactly one known instruction on restore",
		() => {
			const build = (prompt: string) => happyWanExtension(key, { ...choice, prompt });
			const result = build("abc");
			if (!result) throw Error("No extension");
			const prefix = `${result.instruction}\n`;
			const limit = "🌙".repeat(25000 - prefix.length);
			expect(build(limit)).not.toBeNull();
			expect(build(`${limit}!`)).toBeNull();
			const saved = `${prefix}${prefix}Snow.`;
			const id = api ? "toapis" : "poyo";
			// Preserve contradictory scene text verbatim. Only the explicit choice sets direction.
			const scene = "Show what happened before the start.";
			const after = happyWanExtension(key, { ...choice, direction: "after", prompt: scene });
			if (!after) throw Error("No extension");
			const sent = "input" in after.body ? after.body.input.prompt : after.body.prompt;
			expect(restoreHappyWanPrompt(id, after.template, sent)).toEqual({
				direction: "after",
				prompt: scene,
			});
			expect(restoreHappyWanPrompt(id, result.template, saved)).toEqual({
				direction: "before",
				prompt: `${prefix}Snow.`,
			});
			for (const [provider, version, text] of [
				[id, "other", saved],
				[api ? "poyo" : "toapis", result.template, saved],
				[id, result.template, "Snow."],
			] as const)
				expect(restoreHappyWanPrompt(provider, version, text)).toEqual({
					direction: null,
					prompt: text,
				});
		},
	);
}
