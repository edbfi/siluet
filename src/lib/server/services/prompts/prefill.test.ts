import { expect, test } from "bun:test";
import {
	geminiOutputModels,
	geminiRecordings,
	samplingRequest,
} from "../../../../../tests/fixtures/gemini-sampling";
import { standardFixedFixture } from "../../../../../tests/fixtures/video/text-frame-candidate";
import { validateDerivedDraft } from "../../../shared/image-studio/derived";
import { geminiOutput } from "../../../shared/media-catalog/gemini-output";
import { queueRowFor, queueRows } from "../../../shared/media-catalog/image-queue";
import { flashEditOperation } from "../../../shared/media-catalog/registry";
import { videoQueueRowFor } from "../../../shared/media-catalog/video-queue";
import {
	chooseVideoOption,
	createDerivedVideoDraft,
	refusalReason,
	validateDerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import inventory from "../../providers/toapis/video-rows-inventory.json";
import { imagePrefill } from "./image-prefill";
import { attachAgain, optionsChanged, sameModel } from "./restore-options";
import { bodySnapshot, fieldSnapshot, type PromptDraft } from "./snapshot";
import { restoreVideoOptions, videoPrefill } from "./video-prefill";

const prompt = "Picture a lighthouse in the rain";
const savedImage: PromptDraft = {
	v: 1,
	provider: "toapis",
	model: "minimax-h3-image",
	operation: "text-to-image",
	options: {
		aspect_ratio: "7:5",
		resolution: "2K",
		output_format: "jpeg",
		disable_prompt_enhanced: false,
		aigc_watermark: false,
		n: 3,
	},
	text: {},
};

test("Hailuo 2.3 text restores valid settings and flags an incompatible stored tier", () => {
	const saved = {
		...savedImage,
		provider: "poyo",
		model: "hailuo-2.3",
		operation: "text-to-video",
	} as const;
	const row = videoQueueRowFor({ ...saved, route: "POST /api/generate/submit" });
	if (!row) throw new Error("Missing Hailuo 2.3");
	const draft = createDerivedVideoDraft(row, prompt);
	expect(draft.options).toEqual({ duration: 6, resolution: "1080p", prompt_optimizer: false });
	const ten = chooseVideoOption(row, draft.options, "duration", 10).options;
	expect(ten).toEqual({ duration: 10, resolution: "768p", prompt_optimizer: false });
	expect(refusalReason(row, ten, "resolution", "1080p")).not.toBeNull();
	const six = chooseVideoOption(row, ten, "duration", 6).options;
	expect(six.resolution).toBe("768p");
	expect(refusalReason(row, six, "resolution", "1080p")).toBeNull();
	expect(videoPrefill({ ...saved, options: ten }, prompt)).toMatchObject({
		options: ten,
		message: "",
	});
	const invalid = { ...ten, resolution: "1080p" };
	expect(validateDerivedVideoDraft(row, { ...draft, options: invalid }).ok).toBeFalse();
	expect(videoPrefill({ ...saved, options: invalid }, prompt).message).toBe(optionsChanged);
});

test("Run again adds 16:9 to an earlier Kling 2.5 text draft without changing its duration", () => {
	const saved: PromptDraft = {
		v: 1,
		provider: "poyo",
		model: "kling-2.5-turbo-pro",
		operation: "text-to-video",
		options: { duration: 10 },
		text: {},
	};
	expect(videoPrefill(saved, prompt)).toMatchObject({
		options: { duration: 10, aspect_ratio: "16:9" },
		message: optionsChanged,
	});
});

test("Run again restores Kling 3 Standard settings and asks for both frames again", () => {
	const options = { duration: 15, sound: false };
	const saved = {
		...savedImage,
		provider: "poyo",
		model: "kling-3.0/standard",
		operation: "first-and-last-frame-to-video",
		options,
	} as const;
	const restored = videoPrefill(saved, prompt);
	expect(restored).toMatchObject({
		derived: { model: saved.model, operation: saved.operation },
		draft: { prompt },
		message: attachAgain,
	});
	expect(restored.options).toEqual(options);
	expect(restored).not.toHaveProperty("frames");
	expect(restored).not.toHaveProperty("acceptUnknown");
});
test("restores a positioned layer request without its source", () => {
	const options = {
		resolution: "1.5K",
		max_images: 15,
		output_format: "jpeg",
		text_recognition: true,
	};
	const model = "seedream-5.5-layerize";
	const { composer, message } = imagePrefill(
		{ ...savedImage, provider: "poyo", model, operation: "image-layer-decomposition", options },
		prompt,
		"poyo",
	);
	expect(composer).toMatchObject({
		model: "derived",
		provider: "poyo",
		request: { model, prompt, options },
		sources: [],
	});
	expect(message).toBe("Attach the files or links again. Siluet doesn't keep them.");
});

for (const model of geminiOutputModels) {
	const nano = model === "gemini-nano-banana-2.1-official";
	const text: PromptDraft["text"] = nano ? { "metadata.systemInstruction": "Use ink." } : {};

	test(`Run again restores ${model} format, quality and thinking without consent or media`, () => {
		const operation = "reference-image-edit";
		const key = { provider: "toapis", model, operation } as const;
		const row = queueRowFor({ ...key, route: "POST /v1/images/generations" });
		if (!row) throw new Error("Missing Gemini edit row");
		for (const { selection, output, thinking } of geminiRecordings(model)) {
			const request = samplingRequest(model, selection, output, thinking);
			const options = { size: "3:2", ...request.options };
			const body = { prompt, ...request.wire, image_urls: ["https://example.org/private.png"] };
			const { draft } = fieldSnapshot(
				"image",
				key,
				body,
				{ ...options, ...text, acceptUnknown: true },
				row.fields,
			);
			expect(draft).toStrictEqual({ v: 1, ...key, options, text });
			const { composer, message } = imagePrefill(draft, prompt, "poyo");
			expect(composer.request).toStrictEqual({
				model,
				operation,
				prompt,
				options: { ...options, ...text },
				references: [],
			});
			expect(composer).not.toHaveProperty("acceptUnknown");
			expect(composer).toMatchObject({ sources: [], references: { slots: [{ privateName: "" }] } });
			expect(message).toBe(attachAgain);
		}
	});

	test.each(["text-to-image", "reference-image-edit"])(
		`Run again adds PNG to an older ${model} %s draft and keeps its other settings`,
		(operation) => {
			const options = {
				size: "3:2",
				...(model !== "gemini-2.5-flash-image-official" && {
					"metadata.resolution": "2K",
					"metadata.grounding": "web",
				}),
				...(!nano && { "metadata.temperature": 0.125, "metadata.topP": 0 }),
			};
			const saved: PromptDraft = { v: 1, provider: "toapis", model, operation, options, text };
			const { composer, message } = imagePrefill(saved, prompt, "toapis");
			expect(composer.request.options).toStrictEqual({
				...options,
				...text,
				[geminiOutput.mime]: "image/png",
			});
			expect(message).toBe(
				operation === "reference-image-edit" ? `${optionsChanged} ${attachAgain}` : optionsChanged,
			);
			expect(Object.hasOwn(saved.options, geminiOutput.mime)).toBe(false);
		},
	);
}

test("Run again resets only the invalid Gemini pair and keeps a lone threshold", () => {
	const model = "gemini-3.1-flash-image-official";
	const threshold = "metadata.safetySettings.HARM_CATEGORY_CIVIC_INTEGRITY.threshold";
	const method = "metadata.safetySettings.HARM_CATEGORY_CIVIC_INTEGRITY.method";
	const keep = {
		size: "3:2",
		...samplingRequest(model, { topP: 0 }, { mimeType: "image/png" }, "HIGH").options,
		"metadata.safetySettings.HARM_CATEGORY_HARASSMENT.threshold": "OFF",
	};
	const restore = (extra: Record<string, unknown>) =>
		imagePrefill(
			{ ...savedImage, model, options: { ...keep, ...extra } as PromptDraft["options"] },
			prompt,
			"toapis",
		);
	const pair = { [threshold]: "BLOCK_ONLY_HIGH", [method]: "SEVERITY" };
	const valid = restore(pair);
	expect(valid.message).toBe("");
	expect(valid.composer.request.options).toStrictEqual({ ...keep, ...pair });
	for (const invalid of [
		{ [method]: "SEVERITY" },
		{ ...pair, [method]: "old" },
		{ ...pair, [method]: ["SEVERITY"] },
		{ ...pair, [threshold]: false },
	]) {
		const reset = restore(invalid);
		expect(reset.message).toBe(optionsChanged);
		expect(reset.composer.request.options).toStrictEqual(keep);
	}
});

test("Run again restores Seedream 5.0 web search without consent and explains an invalid choice", () => {
	const key = {
		provider: "toapis",
		model: "doubao-seedream-5-0",
		operation: "text-to-image",
	} as const;
	const row = queueRowFor({ ...key, route: "POST /v1/images/generations" });
	if (!row) throw new Error("Missing Seedream 5.0.");
	const base = {
		size: "1:1",
		"metadata.resolution": "3K",
		"metadata.output_format": "png",
		"metadata.watermark": false,
		"metadata.optimize_prompt_options": "standard",
	};
	const options = { ...base, "metadata.tools": "web_search" };
	const { draft } = fieldSnapshot(
		"image",
		key,
		{ prompt },
		{ ...options, acceptUnknown: true },
		row.fields,
	);
	expect(draft.options).toStrictEqual(options);
	const restore = (saved: PromptDraft["options"]) =>
		imagePrefill({ ...draft, options: saved }, prompt, "poyo");
	for (const saved of [base, options]) {
		const { composer, message } = restore(saved);
		expect(composer.request.options).toStrictEqual(saved);
		expect(composer).not.toHaveProperty("acceptUnknown");
		expect(message).toBe("");
	}
	const invalid = restore({ ...base, "metadata.tools": "web" });
	expect(invalid.composer.request.options).toStrictEqual(base);
	expect(invalid.message).toBe(optionsChanged);
});

test("Nano Banana 3 Standard restores valid controls without references and defaults stale choices", () => {
	const restore = (background: string, format?: string, controls = {}) => {
		const options = {
			size: "auto",
			"metadata.resolution": "2K",
			background,
			...(format && { output_format: format }),
			...controls,
		};
		const saved = {
			...savedImage,
			model: "gemini-nano-banana-3",
			operation: "reference-image-edit",
			options,
		};
		return imagePrefill(saved, prompt, "toapis").composer;
	};
	const choices = {
		"metadata.grounding": "image",
		"metadata.thinkingConfig": "min",
		"metadata.media_resolution": "low",
	};
	expect(restore("opaque", "jpeg", choices)).toMatchObject({
		request: { options: { output_format: "jpeg", background: "opaque", ...choices } },
		sources: [],
	});
	for (const format of [undefined, "jpeg"])
		expect(
			restore(
				"transparent",
				format,
				format
					? {
							"metadata.grounding": "on",
							"metadata.thinkingConfig": "minimal",
							"metadata.media_resolution": "1K",
						}
					: {},
			).request,
		).toMatchObject({
			options: {
				output_format: "png",
				background: "transparent",
				"metadata.resolution": "2K",
				"metadata.grounding": "none",
				"metadata.thinkingConfig": "auto",
				"metadata.media_resolution": "ultra_high",
			},
		});
});

test("restores a custom ratio and the reviewed output count", () => {
	const { composer, message } = imagePrefill(savedImage, prompt, "poyo");
	expect(composer.model).toBe("derived");
	expect(composer.request).toMatchObject({ prompt, options: savedImage.options });
	expect(message).toBe("");
});

test("restores custom dimensions and retains valid options beside an invalid field", () => {
	const saved = {
		...savedImage,
		provider: "poyo",
		model: "flux-3-klein",
		options: { size: "2048x1536", seed: "outdated", n: 2 },
	};
	const { composer, message } = imagePrefill(saved, prompt, "poyo");
	const row = queueRows.find(sameModel(saved));
	if (!row) throw new Error("Missing FLUX row.");
	expect(composer.request).toMatchObject({ prompt, options: { size: "2048x1536", n: 2 } });
	expect(validateDerivedDraft(row, composer.request).ok).toBe(true);
	expect(message).toBe("Some options changed back to their defaults.");
});

test("keeps a compatible JPEG and compression setting when the background is obsolete", () => {
	const saved = {
		...savedImage,
		provider: "poyo",
		model: "gpt-image-2.6-flare",
		options: {
			size: "1:1",
			resolution: "1K",
			background: "obsolete",
			output_compression: 27,
			output_format: "jpeg",
			n: 1,
		},
	};
	const { composer, message } = imagePrefill(saved, prompt, "poyo");
	const row = queueRows.find(sameModel(saved));
	if (!row) throw new Error("Missing Flare row.");
	expect(composer.request).toMatchObject({
		prompt,
		options: { output_format: "jpeg", output_compression: 27 },
	});
	expect(validateDerivedDraft(row, composer.request).ok).toBe(true);
	expect(message).toBe("Some options changed back to their defaults.");
});

test.each(["doubao-seedream-4-0", "doubao-seedream-4-5", "doubao-seedream-5-0-lite"])(
	"Run again keeps %s in Review only",
	(model) => {
		const prefill = imagePrefill({ ...savedImage, model }, prompt, "poyo");
		expect(prefill.held).toMatchObject({ provider: "toapis", model });
		expect(prefill.composer.request.prompt).toBe(prompt);
		expect(prefill.message).toContain(model);
	},
);

test("keeps the prompt alone when its model retired", () => {
	const { composer, message } = imagePrefill({ ...savedImage, model: "retired" }, prompt, "poyo");
	expect(composer).toMatchObject({ model: "seedream-5.5", request: { prompt, provider: "poyo" } });
	expect(message).toBe("This model is no longer available. Your prompt is filled in.");
});

test("restores shipped Seedream's exact size and only the permitted framing and output options", () => {
	const { composer, message } = imagePrefill(
		{
			...savedImage,
			model: "doubao-seedream-5-5",
			operation: "reference-image-edit",
			options: {
				size: "2304x1728",
				"metadata.output_format": "png",
				"metadata.background": "transparent",
				"metadata.watermark": true,
			},
		},
		prompt,
		"poyo",
	);
	expect(composer).toMatchObject({
		request: {
			prompt,
			provider: "toapis",
			operation: "edit",
			references: [],
			options: {
				sizeMode: "pixels",
				width: 2304,
				height: 1728,
				outputFormat: "png",
				background: "transparent",
				watermark: true,
			},
		},
	});
	expect(message).toBe("Attach the files or links again. Siluet doesn't keep them.");
});

test("restores video text and seed, and leaves media slots empty even for a promptless operation", () => {
	const result = videoPrefill(
		{
			...savedImage,
			provider: "poyo",
			model: "wan2.5-text-to-video",
			operation: "text-to-video",
			options: { aspect_ratio: "1920*1080", duration: 5, seed: 420 },
			text: { negative_prompt: "Heavy rain" },
		},
		prompt,
	);
	expect(result).toMatchObject({
		draft: { prompt },
		options: { aspect_ratio: "1920*1080", duration: 5, seed: 420, negative_prompt: "Heavy rain" },
		message: "",
	});
	expect(
		imagePrefill(
			{
				...savedImage,
				provider: "poyo",
				model: "bria-rmbg-3.0",
				operation: "image-background-removal",
				options: {},
			},
			"",
			"poyo",
		),
	).toMatchObject({
		composer: { request: { prompt: "", references: [] }, sources: [] },
		message: "Attach the files or links again. Siluet doesn't keep them.",
	});
});

test("Run again restores the last-frame option only for guarded HappyWan Standard text", () => {
	const saved: PromptDraft = {
		v: 1,
		provider: "toapis",
		operation: "text-to-video",
		model: "happywan",
		options: { duration: 5, resolution: "1080p", ratio: "16:9", audio: true, watermark: false },
		text: {},
	};
	const pair = { ...saved, options: { ...saved.options, return_last_frame: true } };
	const restore = (draft: PromptDraft) => videoPrefill(draft, prompt, false, undefined, true);
	expect(restore(pair)).toMatchObject({
		derived: { provider: "toapis", model: "happywan", operation: "text-to-video" },
		options: pair.options,
		message: "",
	});
	expect(restore(saved).options).toEqual(saved.options);
	for (const draft of [
		{ ...pair, model: "happywan-prime" },
		{ ...pair, provider: "poyo" },
		{ ...pair, operation: "first-frame-to-video" },
		{ ...saved, options: { ...saved.options, return_last_frame: false } },
	])
		expect(restore(draft)).not.toHaveProperty("options.return_last_frame");

	const guide = inventory.text.find(({ model }) => model === "happywan");
	if (!guide) throw new Error("Missing HappyWan guide.");
	const digest = guide.sha256;
	try {
		guide.sha256 = "stale";
		expect(restore(pair)).toEqual(videoPrefill(pair, prompt));
	} finally {
		guide.sha256 = digest;
	}
});

test("Wan 2.6 Run again restores only reviewed settings and leaves media empty", () => {
	const guide = inventory.text.find(({ model }) => model === "wan2.6");
	if (!guide) throw new Error("Missing Wan 2.6 guide.");
	const digest = guide.sha256;
	const link = "https://audio.example.org/a.mp3?sig=example";
	for (const operation of ["text-to-video", "first-frame-to-video"] as const) {
		const options = {
			duration: 5,
			watermark: false,
			prompt_extend: true,
			audio: false,
			...(operation === "text-to-video" ? { size: "1280*720" } : { resolution: "720p" }),
		};
		const text = { "metadata.template": link };
		const saved: PromptDraft = {
			v: 1,
			provider: "toapis",
			model: "wan2.6",
			operation,
			options,
			text,
		};
		const restored = videoPrefill(saved, link);
		expect(restored.derived?.operation).toBe(operation);
		expect(restored.options).toStrictEqual({ ...options, ...text });
		expect(restored).not.toHaveProperty("referenceAudio");
		expect(restored.draft).not.toHaveProperty("referenceAudio");
		try {
			guide.sha256 = "0".repeat(64);
			const held = videoPrefill(saved, link);
			expect(held.derived).toBeUndefined();
			expect(held.message).toContain("on hold");
			expect(held.draft.prompt).toBe(link);
		} finally {
			guide.sha256 = digest;
		}
	}
});

test("Run again keeps blank, zero and positive HappyHorse seeds distinct", () => {
	for (const operation of ["text-to-video", "image-reference-to-video"] as const) {
		for (const seed of [undefined, 0, 42]) {
			const options = {
				duration: 5,
				resolution: "720P",
				aspect_ratio: "9:16",
				watermark: false,
				...(seed !== undefined && { seed }),
			};
			const result = videoPrefill(
				{ v: 1, provider: "toapis", model: "happyhorse-1.1", operation, options, text: {} },
				prompt,
			);
			expect(result.options).toStrictEqual(options);
		}
	}
});

test("Run again never changes the saved Seedance 2 text tier to obtain Auto", () => {
	const saved: PromptDraft = {
		...savedImage,
		provider: "poyo",
		model: "seedance-2",
		operation: "text-to-video",
		options: { aspect_ratio: "auto", duration: 7, generate_audio: true },
	};
	for (const resolution of ["4k", undefined]) {
		const options = resolution ? { ...saved.options, resolution } : saved.options;
		expect(videoPrefill({ ...saved, options }, prompt)).toMatchObject({
			options: { resolution: "1080p", aspect_ratio: "1:1", duration: 7, generate_audio: true },
			message: optionsChanged,
		});
	}
});

test("Run again replaces Standard Auto after withdrawal but keeps the saved tier", () => {
	const fixed = standardFixedFixture();
	for (const resolution of ["480p", "720p"]) {
		const options = { resolution, aspect_ratio: "auto", duration: 7, generate_audio: true };
		const saved: PromptDraft = { v: 1, ...fixed.key, options, text: {} };
		expect(restoreVideoOptions(fixed, saved, prompt)).toEqual({
			options: { ...options, aspect_ratio: "1:1" },
			changed: true,
		});
	}
});

test.each(["seedance-2-fast", "seedance-2-mini"])(
	"Run again keeps each saved %s ratio, and a new draft starts at 720p 1:1",
	(model) => {
		const key = {
			provider: "poyo",
			model,
			route: "POST /api/generate/submit",
			operation: "text-to-video",
		} as const;
		const row = videoQueueRowFor(key);
		if (!row) throw new Error(model);
		const settings = { duration: 4, generate_audio: false };
		expect(createDerivedVideoDraft(row).options).toEqual({
			...settings,
			aspect_ratio: "1:1",
			resolution: "720p",
		});
		for (const resolution of ["480p", "720p"])
			for (const aspect_ratio of ["1:1", "9:16", "21:9", "auto"]) {
				const options = { ...settings, aspect_ratio, resolution };
				const saved: PromptDraft = {
					...savedImage,
					provider: "poyo",
					model,
					operation: key.operation,
					options,
				};
				expect(videoPrefill(saved, prompt)).toMatchObject({ derived: key, options, message: "" });
			}
	},
);

test.each([
	["seedance-2", "first-frame-to-video"],
	["seedance-2", "first-and-last-frame-to-video"],
	["seedance-2-fast", "first-frame-to-video"],
	["seedance-2-fast", "first-and-last-frame-to-video"],
	["seedance-2-mini", "first-frame-to-video"],
	["seedance-2-mini", "first-and-last-frame-to-video"],
] as const)("%s %s restores a saved ratio and never fills in Auto", (model, operation) => {
	const key = { provider: "poyo", model, route: "POST /api/generate/submit", operation } as const;
	const settings = { duration: 4, generate_audio: false };
	const restored = (options: PromptDraft["options"]) =>
		videoPrefill({ ...savedImage, provider: "poyo", model, operation, options }, prompt);
	for (const resolution of ["480p", "720p"])
		for (const aspect_ratio of ["1:1", "16:9", "9:16", "auto"]) {
			const options = { ...settings, aspect_ratio, resolution };
			expect(restored(options)).toMatchObject({ derived: key, options });
		}
	if (model === "seedance-2" && operation === "first-and-last-frame-to-video")
		expect(
			restored({ ...settings, resolution: "1080p", aspect_ratio: "auto" }).options,
		).toMatchObject({
			aspect_ratio: "1:1",
			resolution: "1080p",
		});
	// A snapshot from before the ratio was saved, one without any setting, and an unknown ratio.
	for (const options of [{ ...settings, resolution: "480p" }, settings, {}])
		expect(restored(options).options).toMatchObject({ aspect_ratio: "1:1" });
	expect(restored({ ...settings, resolution: "720p", aspect_ratio: "adaptive" })).toMatchObject({
		options: { aspect_ratio: "1:1", resolution: "720p" },
	});
});

test("uses a supported Poyo video framing cell and retains other valid fields", () => {
	const result = videoPrefill(
		{
			...savedImage,
			provider: "poyo",
			model: "h3-max",
			operation: "text-to-video",
			options: { aspect_ratio: "4:3", resolution: "1080p", duration: 9 },
		},
		prompt,
	);
	expect(result).toMatchObject({
		draft: { prompt, aspect_ratio: "4:3", resolution: "1080p", duration: 9 },
		message: "",
	});
});

test("a saved Flash edit only restores its operation and options when enabled", () => {
	const saved: PromptDraft = {
		v: 1,
		provider: "toapis",
		model: "seedance-2-5-flash",
		operation: "video-edit",
		options: { resolution: "480p", generate_audio: false, duration: -1 },
		text: {},
	};
	expect(videoPrefill(saved, prompt, false)).toEqual({
		draft: { prompt, aspect_ratio: "16:9", duration: 5, resolution: "720p", generate_audio: true },
		message: "This model is no longer available. Your prompt is filled in.",
	});
	expect(videoPrefill(saved, prompt, true)).toEqual({
		model: flashEditOperation.key,
		draft: { prompt, aspect_ratio: "16:9", duration: 5, resolution: "480p", generate_audio: false },
		message: "Attach the files or links again. Siluet doesn't keep them.",
	});
});

test("Run again keeps Seedance zero and false and resets only an invalid seed", () => {
	const saved: PromptDraft = {
		v: 1,
		provider: "toapis",
		model: "seedance-2-5",
		operation: "first-frame-to-video",
		options: { seed: 0, watermark: false },
		text: {},
	};
	expect(videoPrefill(saved, prompt)).toMatchObject({
		generation: { seed: 0, watermark: false },
		message: "Attach the files or links again. Siluet doesn't keep them.",
	});
	const changed = videoPrefill(
		{ ...saved, options: { seed: 4294967296, watermark: true } },
		prompt,
	);
	expect(changed).toMatchObject({
		generation: { seed: undefined, watermark: true },
		message:
			"Some options changed back to their defaults. Attach the files or links again. Siluet doesn't keep them.",
	});
});

test("Run again for localized edits restores settings without links or approvals", () => {
	const key = {
		provider: "poyo",
		model: "ideogram-v4.6-edit",
		operation: "localized-mask-image-edit",
	} as const;
	const row = queueRowFor({ ...key, route: "POST /api/generate/submit" });
	if (!row) throw Error("Missing localized edit");
	const options = { quality: "high", seed: 15, n: 3, size: "auto" };
	const input = {
		prompt,
		...options,
		image_urls: ["https://example.org/source"],
		mask_url: "https://example.org/mask",
		reference_image_urls: ["https://example.org/guide"],
	};
	const { draft } = fieldSnapshot(
		"image",
		key,
		{ input },
		{ ...input, acceptUnknown: true },
		row.fields,
	);
	expect(draft).toStrictEqual({ v: 1, ...key, options, text: {} });
	const { composer, message } = imagePrefill(draft, prompt, "poyo");
	expect(composer.request).toStrictEqual({
		model: key.model,
		operation: key.operation,
		prompt,
		options,
		references: [],
		guides: [],
	});
	expect(composer).toMatchObject({ sources: [], guideSources: [] });
	expect(message).toBe(attachAgain);
});

test("Run again restores only the exact Seedance 2.5 web search tool on its text operation", () => {
	const key = { provider: "toapis", model: "seedance-2-5", operation: "text-to-video" };
	const tool = { type: "web_search" };
	const save = (tools: unknown, operation = key.operation) =>
		bodySnapshot("video", { ...key, operation }, { model: key.model, prompt, tools }).draft;
	const saved = save([tool]);
	expect(saved.options).toStrictEqual({ tools: "web_search" });
	expect(videoPrefill(saved, prompt)).toMatchObject({
		generation: { tools: "web_search" },
		message: "",
	});
	for (const tools of [
		"web_search",
		tool,
		[tool, tool],
		[{ ...tool, extra: true }],
		[{ type: "other" }],
		[],
	])
		expect(save(tools).options).toEqual({});
	expect(save([tool], "first-frame-to-video").options).toEqual({});
	for (const changed of [
		{ ...saved, operation: "first-frame-to-video" },
		{ ...saved, options: { tools: "other" } },
	]) {
		const restored = videoPrefill(changed, prompt);
		expect(restored).not.toHaveProperty("generation.tools");
		expect(restored.message).toContain(optionsChanged);
	}
});

test("Run again on Kling O3 text asks for files when the job sent elements, whatever its prompt", () => {
	const saved = {
		v: 1 as const,
		provider: "poyo",
		model: "kling-o3-image",
		operation: "text-to-image",
		options: { output_format: "png", resolution: "4K", size: "16:9", n: 1 },
		text: {},
	};
	const plain = imagePrefill(saved, "Put @Element1 at dusk", "poyo");
	expect(plain.message).toBe("");
	expect(plain.composer.request).not.toHaveProperty("references");
	expect(imagePrefill(saved, "A crane at dusk", "poyo", true).message).toBe(
		"Attach the files or links again. Siluet doesn't keep them.",
	);
});

test("Run again says so when the model no longer takes the elements a job sent", () => {
	for (const [model, operation, attach] of [
		["kling-o3-image", "text-to-image", ""],
		["kling-o3-image-edit", "reference-image-edit", "Attach the files or links again."],
	]) {
		const saved = { v: 1 as const, provider: "poyo", model, operation, options: {}, text: {} };
		const row = queueRows.find(sameModel(saved)) as { references?: object };
		const { references } = row;
		if (!references) throw new Error("Missing references.");
		// A changed source withdraws the offer and leaves the rest of the row.
		row.references = attach ? { ...references, elements: undefined } : undefined;
		try {
			const { message } = imagePrefill(saved, "A crane at dusk", "poyo", true);
			expect(message).toContain(attach);
			expect(message).toEndWith("This model does not take elements now, so they are left out.");
			expect(imagePrefill(saved, "A crane at dusk", "poyo").message).not.toContain("elements");
		} finally {
			row.references = references;
		}
	}
});
