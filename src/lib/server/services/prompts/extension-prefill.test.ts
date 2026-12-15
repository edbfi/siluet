import { expect, test } from "bun:test";
import { videoDefaults } from "../../../shared/video-studio/seedance";
import { extensionTotals } from "../../../shared/video-studio/seedance-extension";
import { extensionBody } from "../../providers/toapis/video/extension";
import { extensionEvidence } from "../../providers/toapis/video/extension-evidence";
import { attachAgain, modelRetired, optionsChanged } from "./restore-options";
import { bodySnapshot } from "./snapshot";
import { videoPrefill } from "./video-prefill";

const prompt = "Continue over the valley";
const editions = ["seedance-2-5", "seedance-2-5-flash"] as const;
function snapshot(model: (typeof editions)[number]) {
	const body = extensionBody(model, {
		prompt,
		duration: 12,
		resolution: "480P",
		generate_audio: false,
		watermark: true,
		seed: 0,
	});
	if (!body) throw new Error("Missing extension body");
	return bodySnapshot("video", { provider: "toapis", model, operation: "video-extension" }, body);
}

test.each(editions)(
	"Run again restores only %s extension controls and rechecks the new clip",
	(model) => {
		const { draft } = snapshot(model);
		Object.assign(draft.options, {
			receipt: "private",
			source: "private.mp4",
			acceptTerms: true,
			token: "private",
			"metadata.measured": 7,
		});
		draft.text.reference_video = "https://private.example/clip";
		const restored = videoPrefill(draft, prompt, false, extensionEvidence);
		expect(restored).toEqual({
			model: {
				provider: "toapis",
				model,
				operation: "video-extension",
				route: "POST /v1/videos/generations",
			},
			draft: { ...videoDefaults, prompt, resolution: "480p", generate_audio: false },
			extension: { duration: 12, watermark: true, seed: 0 },
			message: attachAgain,
		});
		const total = restored.extension?.duration;
		expect(extensionTotals(null, total)).toBeNull();
		expect(extensionTotals({ numerator: "11999", denominator: "1000" }, total)?.selected).toBe(12);
		expect(extensionTotals({ numerator: "12", denominator: "1" }, total)?.selected).toBeNull();
	},
);

test.each(editions)("a disabled trial or stale evidence keeps only the %s prompt", (model) => {
	const { draft } = snapshot(model);
	const retired = { draft: { ...videoDefaults, prompt }, message: modelRetired };
	expect(videoPrefill(draft, prompt, true)).toEqual(retired);
	expect(
		videoPrefill(draft, prompt, true, (id) => ({ ...extensionEvidence(id), page: "stale" })),
	).toEqual(retired);
	for (const patch of [{ provider: "poyo" }, { model: "seedance-2-mini" }])
		expect(videoPrefill({ ...draft, ...patch }, prompt, true, extensionEvidence)).toEqual(retired);
});

test("extension prefill defaults invalid controls independently and preserves seed omission", () => {
	const { draft } = snapshot("seedance-2-5-flash");
	const restore = () => videoPrefill(draft, prompt, false, extensionEvidence);
	delete draft.options.seed;
	expect(restore().extension).toStrictEqual({ duration: 12, watermark: true });
	for (const seed of [-1, 0xffffffff]) {
		draft.options.seed = seed;
		expect(restore().extension?.seed).toBe(seed);
	}
	Object.assign(draft.options, {
		resolution: "1080p",
		duration: 4.5,
		seed: 2 ** 32,
		watermark: "true",
	});
	expect(restore()).toMatchObject({
		draft: { ...videoDefaults, prompt, generate_audio: false },
		message: `${optionsChanged} ${attachAgain}`,
	});
	expect(restore().extension).toStrictEqual({ watermark: false });
});
