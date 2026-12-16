import { expect, test } from "bun:test";
import { happyWanExtension } from "../queue/happywan-extension";
import { happyWanExtensionPrefill, happyWanExtensionSnapshot } from "./happywan-extension";
import { attachAgain, optionsChanged } from "./restore-options";

const routes = {
	poyo: "POST /api/generate/submit",
	toapis: "POST /v1/videos/generations",
} as const;
const frames = [
	{ role: "reference_video", url: "https://clip.example.org/hidden.mov?sig=private#one" },
];
const blank = [{ role: "reference_video", url: "" }];

for (const provider of ["poyo", "toapis"] as const) {
	const api = provider === "toapis";
	const key = {
		provider,
		route: routes[provider],
		operation: "video-extension",
		model: "happywan",
	} as const;
	const scene = `Extend ${api ? "Video 1" : "Video1"} only before its first frame.\n🌒  Rise.\n  And fall.`;
	const choice = {
		prompt: `  ${scene}  `,
		direction: "before",
		resolution: "480p",
		duration: 2,
		audio: false,
		...(api && { watermark: true }),
		frames,
	} as const;

	for (const model of ["happywan", "happywan-prime"] as const) {
		test(`${provider} ${model} saves only the sent prompt, its template and selectable wires`, () => {
			for (const resolution of ["480p", "720p", "1080p"]) {
				for (const direction of ["before", "after"] as const) {
					const audio = direction === "after";
					const duration = resolution === "1080p" ? 45 : 2;
					const watermark = resolution === "720p";
					const toggles = api ? { audio, watermark } : { audio };
					const request = { ...choice, direction, duration, resolution, ...toggles };
					const selected = { ...key, model };
					const build = happyWanExtension(selected, request);
					if (!build) throw Error("Invalid extension fixture");
					const sent = "input" in build.body ? build.body.input.prompt : build.body.prompt;
					const saved = happyWanExtensionSnapshot(build);
					expect(saved).toStrictEqual({
						studio: "video",
						prompt: sent,
						draft: {
							v: 1,
							provider,
							model,
							operation: key.operation,
							options: {
								template: build.template,
								duration,
								resolution,
								...(api ? { audio, watermark } : { generate_audio: audio }),
							},
							text: {},
						},
					});
					const restored = happyWanExtensionPrefill(saved.draft, sent);
					expect(restored).toStrictEqual({
						model: selected,
						draft: { ...request, prompt: scene, frames: blank },
						requiresCorrection: false,
						requiresReview: true,
						message: attachAgain,
					});
					expect(happyWanExtension(selected, restored?.draft)).toBeNull();
					expect(happyWanExtension(selected, { ...restored?.draft, frames })?.body).toEqual(
						build.body,
					);
				}
			}
		});
	}

	function snapshot() {
		const build = happyWanExtension(key, choice);
		if (!build) throw Error("Invalid extension fixture");
		const saved = happyWanExtensionSnapshot(build);
		if (!saved.prompt) throw Error("Missing sent prompt");
		return { draft: saved.draft, prompt: saved.prompt };
	}

	test(`${provider} saves the build's version and ignores additional provider fields`, () => {
		const build = happyWanExtension(key, choice);
		if (!build) throw Error("Invalid extension fixture");
		const expected = happyWanExtensionSnapshot(build);
		expected.draft.options.template = "future";
		Object.assign("input" in build.body ? build.body.input : build.body, {
			hostname: build.hostname,
			task_id: "id",
			authorization: "secret",
			consent: true,
			description: scene,
		});
		expect(happyWanExtensionSnapshot({ ...build, template: "future" })).toStrictEqual(expected);
	});

	test(`${provider} defaults stale controls independently and discards untrusted extras`, () => {
		const { draft, prompt } = snapshot();
		Object.assign(draft.options, {
			frames,
			hostname: "clip.example.org",
			token: "secret",
			consent: true,
			task_id: "id",
			preview: "private",
			ratio: "16:9",
			direction: "after",
			...(api ? { generate_audio: false } : { audio: false, watermark: true }),
		});
		draft.text.prompt = "override";
		const restore = () => happyWanExtensionPrefill(draft, prompt);
		for (const duration of [1, 46, 2.5, "12", -1]) {
			draft.options.duration = duration;
			expect(restore()?.draft).toStrictEqual({
				...choice,
				duration: 5,
				frames: blank,
				prompt: scene,
			});
			expect(restore()?.message).toBe(`${optionsChanged} ${attachAgain}`);
		}
		Object.assign(draft.options, {
			duration: 12,
			resolution: "4k",
			[api ? "audio" : "generate_audio"]: "false",
		});
		if (api) delete draft.options.watermark;
		expect(restore()?.draft).toStrictEqual({
			...choice,
			duration: 12,
			resolution: "1080p",
			audio: true,
			...(api && { watermark: false }),
			frames: blank,
			prompt: scene,
		});
		expect(restore()?.message).toBe(`${optionsChanged} ${attachAgain}`);
	});

	test(`${provider} requires correction for unknown versions or mismatched instructions`, () => {
		const { draft, prompt } = snapshot();
		const check = (text: string) => {
			const restored = happyWanExtensionPrefill(draft, text);
			expect(restored?.draft).toStrictEqual({
				...choice,
				frames: blank,
				direction: null,
				prompt: text,
			});
			expect(restored?.requiresCorrection).toBe(true);
			expect(restored?.requiresReview).toBe(true);
			expect(restored?.message).toContain(attachAgain);
			expect(happyWanExtension(key, { ...restored?.draft, frames })).toBeNull();
		};
		check(prompt.replace("Video", "Clip"));
		draft.options.template = "future";
		check(prompt);
		delete draft.options.template;
		check(prompt);
	});

	test(`${provider} ignores unrelated saved keys`, () => {
		const { draft, prompt } = snapshot();
		for (const patch of [
			{ model: "happywan-pro" },
			{ operation: "video-edit" },
			{ provider: "other" },
		])
			expect(happyWanExtensionPrefill({ ...draft, ...patch }, prompt)).toBeNull();
	});
}
