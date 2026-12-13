import { expect, test } from "bun:test";
import {
	parsePickerToken,
	pickerRows,
	pickerToken,
	poyoPickerRows,
	queuedVideoChoices,
	queueImageRows,
	queueVideoRows,
	reviewOnlyFamily,
	reviewOnlyGroups,
	reviewOnlyImageRows,
	reviewOnlyVideoRows,
	videoRowLabel,
} from "./picker";
import { videoQueueRows } from "./video-queue";

const images = pickerRows.filter((row) => row.media === "image");
const ofProvider = (rows: typeof pickerRows, provider: string) =>
	rows.filter((row) => row.provider === provider);

test("the merged list is Poyo.ai's rows, then ToAPIs' image rows", () => {
	expect(poyoPickerRows.every((row) => row.provider === "poyo")).toBe(true);
	expect(pickerRows.slice(0, poyoPickerRows.length)).toEqual([...poyoPickerRows]);
	const toapis = pickerRows.slice(poyoPickerRows.length);
	// Three additional Review-only ToAPIs image rows on December 12.
	expect(toapis).toHaveLength(43);
	expect(toapis.every((row) => row.provider === "toapis" && row.media === "image")).toBe(true);
});

test("every derived image row sits in exactly one picker group: Queue when any operation queues", () => {
	for (const row of images) {
		const groups = [queueImageRows, reviewOnlyImageRows].filter((group) =>
			group.some((listed) => listed.provider === row.provider && listed.model === row.model),
		);
		expect([row.provider, row.model, groups.length]).toEqual([row.provider, row.model, 1]);
	}
	const queued = ofProvider(queueImageRows, "poyo").map(({ model }) => model);
	// Edit-only models and models with both operations list beside the text-to-image ones.
	for (const model of ["nano-banana-2-edit", "gpt-image-2-edit", "flux-3-klein-edit", "flux-dev"])
		expect(queued).toContain(model);
	// Background removal queues from G6, after the acknowledgement.
	expect(queued).toContain("bria-rmbg-3.0");
	// Counted per provider: ToAPIs H3 queues on its own contract.
	// 30 with Nano Banana 3 (31c3c39), and 29 once its docs page's one image queues it (2026-12-10).
	expect(ofProvider(reviewOnlyImageRows, "poyo")).toHaveLength(39);
	expect(queued).toContain("nano-banana-3");
	const held = ofProvider(reviewOnlyImageRows, "toapis");
	expect(held).toHaveLength(8);
	expect(held.some((row) => row.model === "gemini-nano-banana-3-official")).toBe(true);
	expect(held.some((row) => row.model === "muse-image")).toBe(true);
	const offered = ofProvider(queueImageRows, "toapis");
	expect(offered).toHaveLength(35);
	expect(offered.find((row) => row.model === "doubao-seedream-5-0-lite")?.queue).toEqual([
		"text-to-image",
		"reference-image-edit",
		"sequential-image-set",
	]);
	expect(offered.some((row) => row.model === "doubao-seedream-5-0-pro-global")).toBe(true);
	for (const provider of ["poyo", "toapis"])
		expect(
			ofProvider(queueImageRows, provider).length +
				ofProvider(reviewOnlyImageRows, provider).length,
		).toBe(ofProvider(images, provider).length);
});

test("IDs both providers offer are listed apart, each under its own provider's token", () => {
	for (const model of ["minimax-h3-image", "flux-2-pro", "gpt-image-2.5-flare"]) {
		const listed = images.filter((row) => row.model === model);
		expect(listed.map((row) => row.provider)).toEqual(["poyo", "toapis"]);
		expect(listed.map(pickerToken)).toEqual([`poyo:${model}`, `toapis:${model}`]);
	}
	// The token splits at the first colon, so an ID keeps any colon of its own.
	expect(parsePickerToken("toapis:minimax-h3-image")).toEqual({
		provider: "toapis",
		model: "minimax-h3-image",
	});
	expect(parsePickerToken("poyo:a:b")).toEqual({ provider: "poyo", model: "a:b" });
	expect(parsePickerToken("seedream-5.5")).toBeNull();
	expect(parsePickerToken("other:x")).toBeNull();
	expect(new Set(images.map(pickerToken)).size).toBe(images.length);
});

test("no released Seedream entry repeats, and neither retired VIP ID is listed", () => {
	const models = images.map((row) => row.model);
	for (const model of [
		"doubao-seedream-5-5",
		"seedream-5.5",
		"gemini-3-pro-image-preview-vip",
		"gemini-3.1-flash-image-preview-vip",
	])
		expect(models).not.toContain(model);
});

test("each provider's derived rows form their own family", () => {
	expect(reviewOnlyFamily("image")).toBe("Poyo.ai image");
	expect(reviewOnlyFamily("video")).toBe("Poyo.ai video");
	expect(reviewOnlyFamily("image", "toapis")).toBe("ToAPIs image");
});

const videos = poyoPickerRows.filter((row) => row.media === "video");
// Every firm text-to-video row whose example output is an MP4 queues: from T8, and wan2.5 from T9.
// Runway Gen-4.5, Seedance 1.0 Pro and Wan 2.6 queue on their vendors' frame bounds, and Kling 2.5
// Turbo Pro and 2.6 on those bounds and their model pages' one output.
const projected = [
	"flux-3-max/text-to-video",
	"flux-3.1-fast/text-to-video",
	"flux-3.1/text-to-video",
	"flux-3/text-to-video",
	"gemini-omni-1.1-flash",
	"gemini-omni-1.2-flash",
	"grok-imagine-video-1.5",
	"h3-max-turbo",
	// Host documentation sizes their text (2026-12-10).
	"hailuo-02",
	"happy-horse",
	"happy-horse-1.1",
	"kling-2.5-turbo-pro",
	"kling-2.6",
	"kling-3.0-turbo/pro",
	"kling-3.0-turbo/standard",
	"kling-3.0/pro",
	"kling-3.0/standard",
	"kling-4.0-flash",
	"kling-o3/pro",
	"kling-o3/standard",
	"ltx-2.5-fast",
	"ltx-2.5-pro",
	"magi-2",
	// Their WebM example holds lifted on documentation (2026-12-10).
	"omni-flash",
	"pixverse-v6-max",
	"runway-gen-4.5",
	"seedance-1.0-pro",
	"seedance-2",
	"seedance-2-fast",
	"seedance-2-mini",
	"seedance-2.5",
	"seedance-2.5-flash",
	"veo3.1-fast-official",
	"veo3.1-lite",
	"veo3.1-lite-official",
	"veo3.1-quality-official",
	"wan2.2-text-to-video-fast",
	"wan2.5-text-to-video",
	"wan2.6-text-to-video",
	"wan2.7-text-to-video",
	"wan3.0-prime-text-to-video",
	"wan3.0-text-to-video",
];

test("the projected video rows sit in the Queue group, each labelled with its MP4 output", () => {
	// G8: H3 Max's derived frame operations queue beside its shipped text, and each model lists the
	// frame operations its task queues; frame-only IDs list only their frames.
	const composer = videoQueueRows.map(({ key }) => key);
	expect(queueVideoRows.map(({ model }) => model).sort()).toEqual(
		[...new Set(composer.map(({ model }) => model))].sort(),
	);
	expect(
		[
			...new Set(
				composer.filter(({ operation }) => operation === "text-to-video").map(({ model }) => model),
			),
		].sort(),
	).toEqual(projected);
	for (const row of queueVideoRows)
		expect(row.queue).toEqual(
			composer.filter(({ model }) => model === row.model).map(({ operation }) => operation),
		);
	expect(queueVideoRows.length + ofProvider(reviewOnlyVideoRows, "poyo").length).toBe(
		videos.length,
	);
	expect(reviewOnlyVideoRows.some(({ model }) => projected.includes(model))).toBe(false);
	expect(videoRowLabel("h3-max-turbo")).toBe("h3-max-turbo · MP4");
});

test("a row whose WebM example hold lifted queues its text; its other modes keep their holds", () => {
	for (const model of [
		"omni-flash",
		"veo3.1-fast-official",
		"veo3.1-lite-official",
		"veo3.1-quality-official",
	]) {
		expect(reviewOnlyVideoRows.some((row) => row.model === model)).toBe(false);
		expect(queueVideoRows.find((row) => row.model === model)).toMatchObject({
			queue: ["text-to-video"],
			// Google's Gemini Omni statement covers text to video alone, and Google's Veo page
			// contradicts itself on Lite's image inputs, so their other modes keep the WebM hold,
			// which reads before the frame hold.
			reason:
				model === "omni-flash" || model === "veo3.1-lite-official"
					? "Poyo.ai's example output for this model is WebM, which Gallery cannot save yet"
					: "Poyo.ai does not document this model's video frame size",
		});
	}
});

test("standard ToAPIs Mini has one model choice for text, frame and reference generation", () => {
	const mini = queuedVideoChoices.filter((row) => pickerToken(row) === "toapis:seedance-2-mini");
	expect(mini).toHaveLength(1);
	expect(mini[0].queue).toEqual([
		"text-to-video",
		"first-frame-to-video",
		"first-and-last-frame-to-video",
		"image-reference-to-video",
		"video-reference-to-video",
		"multimodal-reference-to-video",
	]);
});

test("a ToAPIs text key held after its container settled is listed Review-only with its first missing fact", async () => {
	const { default: inventory } = await import(
		"../../server/providers/toapis/video-rows-inventory.json"
	);
	const held = ofProvider(reviewOnlyVideoRows, "toapis");
	expect(held).toEqual([
		// Its owner-approved retry settled MP4 on 2026-12-10; its page states no frame either.
		{
			provider: "toapis",
			model: "MiniMax-Hailuo-02",
			media: "video",
			operations: ["text-to-video"],
			reason: "ToAPIs does not document this model's video frame size",
		},
		{
			provider: "toapis",
			model: "MiniMax-Hailuo-2.3",
			media: "video",
			operations: ["text-to-video"],
			reason: "ToAPIs does not document this model's video frame size",
		},
	]);
	// Each inventory entry holds it on frames, and it never queues.
	for (const row of held) {
		const entry = inventory.text.find(({ model }) => model === row.model);
		expect(entry && "firstMissing" in entry && entry.firstMissing).toMatch(/^frames: /);
		expect(queuedVideoChoices.some((choice) => pickerToken(choice) === pickerToken(row))).toBe(
			false,
		);
	}
	expect(reviewOnlyFamily("video", "toapis")).toBe("ToAPIs video");
});

test("the video picker's Review-only groups list each provider with rows, and none empty", () => {
	expect(
		reviewOnlyGroups(reviewOnlyVideoRows).map(({ provider, rows }) => [provider, rows.length]),
	).toEqual([
		["poyo", ofProvider(reviewOnlyVideoRows, "poyo").length],
		["toapis", 2],
	]);
	const poyoOnly = ofProvider(reviewOnlyVideoRows, "poyo");
	expect(reviewOnlyGroups(poyoOnly).map(({ provider }) => provider)).toEqual(["poyo"]);
	expect(reviewOnlyGroups([])).toEqual([]);
});
